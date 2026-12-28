/**
 * DAG Workflow step worker - processes step jobs dispatched by the DAG engine.
 *
 * Reads template context from the DAG Run Store, since each DAG job is
 * dispatched individually.
 *
 * @module
 */

import { mkdirSync } from "node:fs";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type {
  ExtensionContext,
  Logger,
  QueueJob,
  ResolvedConnection,
  StepExecutionContext,
  StepTemplateOverrides,
  StepTypeHandler,
} from "@ext/types";
import { missingCapabilities } from "@shared/connections";
import type { OutputSchemaShorthand } from "@shared/workflows";
import { mintIdentityToken, resolveInitiatorToken } from "@src/auth";
import { SANDBOX_TOOL_NAMES } from "@src/tools/file";
import { WORK_DIR_MAX_FILE_READ_BYTES } from "@src/tools/sandbox";
import { runWithIdentity } from "@src/utils/fetch";
import type { TemplateVariableResolver } from "@src/variables";
import { type IFileSystem, ReadWriteFs } from "just-bash";
import { outputInstruction, parseAgentOutput, repairInstruction } from "./agentOutput";
import type { DagStepJobData } from "./dagEngine";
import * as dagRunStore from "./dagRunStore";
import { runInRunScope } from "./runLineage";
import type { TemplateContext, TemplateSecretResolver } from "./template";
import { resolveTemplates } from "./template";

/** Dependencies injected into the DAG step worker. */
export interface DagStepWorkerDeps {
  /** The extension context for running agents. */
  ctx: ExtensionContext;
  /** Emits an agent event onto the shared event bus. */
  emitEvent: (event: AgentEvent, jobId: string, jobData: DagStepJobData) => void;
  /** Logger instance. */
  log: Logger;
  /** Looks up a registered custom step type handler by type name. */
  getStepHandler?: (type: string) => StepTypeHandler | undefined;
}

/**
 * Resolves a connection for a step, as consumer `workflow:<workflowName>`,
 * after checking that it has the capabilities the step needs.
 *
 * @param ctx - The workflows extension context
 * @param workflowName - The step's workflow
 * @param name - Connection name
 * @param capabilities - Capabilities the step needs
 * @returns The connection with its secrets
 * @throws If there is no such connection, it lacks a capability, or resolving it is refused
 */
async function resolveStepConnection(
  ctx: ExtensionContext,
  workflowName: string,
  name: string,
  capabilities: readonly string[] = [],
): Promise<ResolvedConnection> {
  const info = ctx.connections.get(name);
  if (!info) throw new Error(`Connection "${name}" not found (set it up on the Connections page)`);
  const missing = missingCapabilities(info.capabilities, capabilities);
  if (info.typeAvailable && missing.length > 0) {
    throw new Error(`Connection "${name}" (type ${info.type}) cannot be used here: it lacks ${missing.join(", ")}`);
  }
  return ctx.connections.resolve(name, { consumer: `workflow:${workflowName}` });
}

/**
 * Builds the template context for a DAG step by reading all accumulated
 * results from the DAG Run Store.
 *
 * @param data - The DAG step job data
 * @param deps - Worker dependencies
 * @returns Template context with trigger payload and all previous step results
 */
async function buildDagTemplateContext(data: DagStepJobData, deps: DagStepWorkerDeps): Promise<TemplateContext> {
  // Read accumulated state from Run Store
  const run = dagRunStore.get(data.workflowRunId);
  const stepResults = run?.stepResults ?? {};
  const triggerPayload = run?.triggerPayload ?? data.triggerPayload;

  // Build a secret resolver from the vault. Left undefined without a vault, in
  // which case {{secret.KEY}} expressions are left literal with a warning by
  // the engine, never sent out as an empty credential.
  const workflowName = data.workflowName;
  const secrets = deps.ctx.internal?.secrets;
  const secretStore: TemplateSecretResolver | undefined = secrets
    ? {
        async resolve(name: string, consumer: string) {
          const value = await secrets.resolveAs(name, consumer);
          return { value, granted: value !== null, reason: value === null ? "denied or not found" : undefined };
        },
      }
    : undefined;

  // Build a variable resolver from the injected variable store (non-sensitive,
  // no ACL). Left undefined when the store is not available, in which case
  // {{var.KEY}} expressions are left literal with a warning by the engine.
  const variableStore: TemplateVariableResolver | undefined = deps.ctx.internal?.variables
    ? {
        resolve: (key: string) => deps.ctx.internal!.variables.resolve(key),
        has: (key: string) => deps.ctx.internal!.variables.has(key),
      }
    : undefined;

  // Build iteration context if this step is inside an iterator body
  let iterationContext: TemplateContext["iterationContext"];
  if (data.iteratorSlug && run) {
    const iterState = run.stepResults[data.iteratorSlug] as
      | { items: unknown[]; cursor: number; as: string }
      | undefined;
    if (iterState && Array.isArray(iterState.items)) {
      iterationContext = {
        item: iterState.items[iterState.cursor],
        itemIndex: iterState.cursor,
        as: iterState.as ?? "item",
      };
    }
  }

  return {
    triggerPayload,
    stepResults,
    stepConfigs: data.allStepDefs,
    workflowName,
    run: run ? dagRunStore.toRunTemplateInfo(run) : undefined,
    secretStore,
    variableStore,
    iterationContext,
  };
}

/**
 * Formats resolved skill entries into the `<available_skills>` XML block.
 */
function buildSkillsContext(skills: string[], deps: DagStepWorkerDeps): string {
  const entries = skills
    .map((name) => deps.ctx.skills.resolve(name))
    .filter((entry): entry is NonNullable<typeof entry> => !!entry);

  if (entries.length === 0) return "";

  const skillBlocks = entries.map((e) => {
    const fm = e.frontmatter;
    const lines = [`<name>${fm.name}</name>`, `<description>${fm.description}</description>`];
    for (const [key, value] of Object.entries(fm)) {
      if (key !== "name" && key !== "description") lines.push(`${key}: ${value}`);
    }
    return `<skill>\n${lines.join("\n")}\n</skill>`;
  });

  return `<available_skills>\n${skillBlocks.join("\n")}\n</available_skills>`;
}

/**
 * Builds the system prompt for a DAG workflow agent step.
 */
function buildDagStepSystemPrompt(skills: string[] | undefined, deps: DagStepWorkerDeps): string {
  let prompt = ["You are a very knowledgeable expert acting as a workflow step processor."];

  if (skills && skills.length > 0) {
    const skillsContext = buildSkillsContext(skills, deps);

    prompt = prompt.concat([
      "",
      "The following skills provide specialized instructions.",
      "",
      skillsContext,
      "",
      "Always use the most precise skill for the job. Do not ask questions. Do not mention which skills or tools are available to you or which skills or tools you are going to use when responding.",
      "Use the exec tool to read the skill's full file. Example: \n ```sh\nskill read <skill-name>\n```",
      "",
      "You may only perform actions that correspond to available tools or skills. If a requested action has no matching tool or skill, state clearly that it cannot be done and explain what's actually possible.",
      "BEFORE attempting any multi-step operation:",
      "1. List the tools you'll need",
      "2. Verify each one is in your available_skills list or available as tool call",
      "3. Only proceed if ALL required capabilities exist",
      "",
      "When you execute a command, you will receive its output. Analyze the output carefully before responding.",
      "",
    ]);
  }

  prompt.push("Execute the task described in the prompt precisely.", "");
  return prompt.join("\n");
}

/**
 * Creates the DAG step processor function for the workflows:steps queue.
 *
 * @param deps - Worker dependencies
 * @returns A job processor that handles agent and custom extension step types
 */
export function createDagStepProcessor(deps: DagStepWorkerDeps) {
  // Virtual filesystem scoped to the work directory, shared across all steps
  // processed by this worker. Mirrors the `fs` given to sandbox command
  // handlers (`CommandContext.fs`). `ReadWriteFs` validates its root eagerly,
  // so ensure the work directory exists before constructing it (the directory
  // is normally created at boot, but a step may run before anything writes to
  // it). Built lazily on first use so constructing a processor never touches
  // the filesystem.
  let stepFs: IFileSystem | undefined;
  const getStepFs = (): IFileSystem => {
    if (!stepFs) {
      mkdirSync(deps.ctx.paths.work, { recursive: true });
      stepFs = new ReadWriteFs({ root: deps.ctx.paths.work, maxFileReadSize: WORK_DIR_MAX_FILE_READ_BYTES });
    }
    return stepFs;
  };

  /**
   * Executes a single DAG step (template resolution + agent/custom handler).
   * Closes over the worker deps and the lazy step filesystem.
   *
   * @param job - The DAG step job.
   * @returns The step's result value.
   */
  async function processStep(job: QueueJob<DagStepJobData>): Promise<unknown> {
    const { stepDef, stepSlug, workflowName } = job.data;

    await job.log(`[${workflowName}] DAG step: ${stepSlug} (${stepDef.type})`);

    const tmplCtx = await buildDagTemplateContext(job.data, deps);
    let value: unknown;

    try {
      if (stepDef.type === "agent") {
        const agentDef = stepDef as {
          type: "agent";
          prompt: string;
          tools?: string[];
          skills?: string[];
          outputSchema?: OutputSchemaShorthand;
        };
        value = await executeDagAgentStep(job, agentDef.prompt, agentDef, tmplCtx, deps);
      } else {
        // Custom step type handler
        const handler = deps.getStepHandler?.(stepDef.type);
        if (!handler) {
          throw new Error(`No handler registered for step type "${stepDef.type}"`);
        }

        // Pass the RAW step definition to the handler; do NOT pre-resolve its
        // string fields here. Handlers resolve the fields they consume via
        // `ctx.resolveTemplate(...)` themselves (see the built-in and external
        // step types). Pre-resolving would (a) double-resolve every field a
        // handler already resolves, and (b) break handlers that depend on
        // receiving raw `{{...}}` expressions - most importantly sandbox-exec,
        // which binds each expression to a shell env var for injection safety.
        // Inlining the resolved value before that binder runs lets shell
        // metacharacters (e.g. the braces/quotes in a JSON payload) reach the
        // shell unquoted, corrupting the command. Handing over the raw stepDef
        // also matches the documented contract ("the full step definition
        // object from the workflow JSON5").
        const context: StepExecutionContext & { triggerPayload: unknown } = {
          // Overrides are overlaid onto a shallow copy so the shared context
          // (and the run's accumulated results) is never mutated.
          resolveTemplate: async (template: string, overrides?: StepTemplateOverrides) => {
            // Notices are logged here: handlers only see warnings, which some of them fail on.
            const { notices, ...resolution } = await resolveTemplates(
              template,
              overrides?.stepResults
                ? { ...tmplCtx, stepResults: { ...tmplCtx.stepResults, ...overrides.stepResults } }
                : tmplCtx,
            );
            for (const n of notices) await job.log(`Template notice: ${n}`);
            return resolution;
          },
          log: deps.log,
          workDir: deps.ctx.paths.work,
          fs: getStepFs(),
          jobLog: async (msg: string) => job.log(msg),
          signal: job.signal,
          workflowRunId: job.data.workflowRunId,
          resolveConnection: (name, capabilities) => resolveStepConnection(deps.ctx, workflowName, name, capabilities),
          stepSlug,
          stepResults: tmplCtx.stepResults,
          triggerPayload: tmplCtx.triggerPayload,
        };

        value = await handler.execute(stepDef as unknown as Record<string, unknown>, context);
      }
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      await job.log(`Step "${stepSlug}" failed: ${errorMsg}`);
      throw err;
    }

    return value;
  }

  return async (job: QueueJob<DagStepJobData>): Promise<unknown> => {
    // Bind the run's initiating identity for the whole step so any internal call
    // (agent skills, ctx.fetch, custom step handlers hitting /ext or /api) is
    // authorized as that user rather than a shared privileged identity. If the
    // initiator can no longer be authenticated (disabled/deleted) the step is
    // refused instead of escalating to the ambient/system identity; only runs
    // with no recorded initiator execute as system.
    const { initiatorUserId, workflowRunId } = job.data;
    const token = resolveInitiatorToken(initiatorUserId, mintIdentityToken);
    // Runs started while this step executes count as this run's children.
    const dispatchDepth = dagRunStore.get(workflowRunId)?.dispatchDepth ?? 0;
    const inRunScope = () => runInRunScope(workflowRunId, dispatchDepth, () => processStep(job));
    return token ? runWithIdentity(token, inRunScope, initiatorUserId) : inRunScope();
  };
}

/**
 * Executes a DAG agent step.
 *
 * With an `outputSchema`, the prompt asks for a JSON object of that shape and
 * the parsed object becomes the result. An answer that does not match gets one
 * repair turn in the same session; a second mismatch fails the step.
 *
 * @returns The agent's text answer, or the parsed object when an `outputSchema` is declared
 * @throws When a template does not resolve, a tool or skill is unavailable, or the answer does not match the `outputSchema`
 */
async function executeDagAgentStep(
  job: QueueJob<DagStepJobData>,
  prompt: string,
  agentDef: { tools?: string[]; skills?: string[]; outputSchema?: OutputSchemaShorthand },
  tmplCtx: TemplateContext,
  deps: DagStepWorkerDeps,
): Promise<unknown> {
  const { resolved, warnings, notices } = await resolveTemplates(prompt, tmplCtx);
  for (const n of notices) await job.log(`Template notice: ${n}`);
  for (const w of warnings) await job.log(`Template warning: ${w}`);
  if (warnings.length > 0) {
    throw new Error(warnings[0]);
  }

  const skills = agentDef.skills;
  const systemPrompt = buildDagStepSystemPrompt(skills, deps);

  // Resolve tool names
  const tools: string[] = agentDef.tools ? [...agentDef.tools] : [];
  if (skills && skills.length > 0 && !tools.includes("exec")) {
    tools.unshift("exec");
  }

  // Validate tools availability
  const availableTools = new Set([...deps.ctx.tools.names(), ...SANDBOX_TOOL_NAMES]);
  const missingTools = tools.filter((t) => !availableTools.has(t));
  if (missingTools.length > 0) {
    throw new Error(`Unavailable tools: ${missingTools.join(", ")}`);
  }

  // Validate skills availability
  if (skills && skills.length > 0) {
    const availableSkills = new Set(deps.ctx.skills.names());
    const missingSkills = skills.filter((s) => !availableSkills.has(s));
    if (missingSkills.length > 0) {
      throw new Error(`Unavailable skills: ${missingSkills.join(", ")}`);
    }
  }

  const ask = async (content: string): Promise<string> => {
    deps.ctx.sessions.append(job.data.sessionId, { role: "user", content, timestamp: Date.now() });
    const result = await deps.ctx.agent.run(job, {
      systemPrompt,
      tools,
      skills,
      sessionId: job.data.sessionId,
      onAgentEvent: (event) => deps.emitEvent(event, job.id, job.data),
    });
    return result.answer;
  };

  const { outputSchema } = agentDef;
  if (!outputSchema) return ask(resolved);

  const first = parseAgentOutput(await ask(`${resolved}\n\n${outputInstruction(outputSchema)}`), outputSchema);
  if (first.ok) return first.value;
  await job.log(`Answer does not match outputSchema (${first.errors.join("; ")}), asking once more`);
  const second = parseAgentOutput(await ask(repairInstruction(first.errors)), outputSchema);
  if (second.ok) return second.value;
  throw new Error(`The answer does not match the step's outputSchema: ${second.errors.join("; ")}`);
}
