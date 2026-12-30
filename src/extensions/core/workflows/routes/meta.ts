/**
 * Editor metadata routes: tools, skills, step types, validation, draft
 * analysis, trigger refs, output schema inference, and the files that failed
 * to load.
 *
 * @module
 */

import type { AssignablesResponse } from "@shared/portal";
import type { OutputSchemas } from "@shared/workflows";
import { Value } from "@sinclair/typebox/value";
import { resolveHandlerOutputSchema } from "@src/extensions/engine/stepTypeSerialization";
import { describeApproval, getBinding } from "../approvalStore";
import { listAssignable } from "../assigneeCheck";
import * as dagRunStore from "../dagRunStore";
import { validateCfEdges, validateDag } from "../dagValidation";
import { listEngineStepTypes } from "../engineStepTypes";
import { inferSchemaFromRuns, type SchemaSampleSource } from "../schemaSample";
import { type DagWorkflowDefinition, DagWorkflowDefinitionSchema, workflowDefinitionErrors } from "../schemas";
import { fetchTriggerRefs } from "../triggerRefs";
import { buildOutputSchemas, getDependencyWarnings } from "../workflowAnalysis";
import type { WorkflowRouteDeps } from "./types";

/** Runs read per page while looking for the newest schema sample. */
const SAMPLE_PAGE_SIZE = 20;

/**
 * Registers the editor metadata routes (`/meta/*`).
 *
 * @param deps - Shared extension state and services
 */
export function registerMetaRoutes(deps: WorkflowRouteDeps): void {
  const { ctx, store, loadErrors, analyzeWorkflow } = deps;

  /** Workflow files that are not loaded, with the reason (see `WorkflowLoadError`). */
  ctx.routes.register("GET", "/meta/load-errors", async () => Response.json(loadErrors.loadErrors()));

  /**
   * Whether each workflow is approved and starts on its own, by name. Backs
   * `workflow list`, which reads everything else from the files.
   */
  ctx.routes.register("GET", "/meta/approvals", async () => {
    const approvals = [...store.values()].map((wf) => {
      const binding = getBinding(wf.name);
      return [wf.name, { state: describeApproval(wf, binding).state, autoStart: binding.autoStart }] as const;
    });
    return Response.json(Object.fromEntries(approvals));
  });

  ctx.routes.register("GET", "/meta/tools", async () => {
    return Response.json(ctx.tools.names().sort());
  });

  ctx.routes.register("GET", "/meta/skills", async () => {
    return Response.json(ctx.skills.names().sort());
  });

  /**
   * Returns the names of all loaded workflows, sorted. For callers that only
   * count or suggest workflows: unlike the list, it analyzes nothing.
   */
  ctx.routes.register("GET", "/meta/names", async () => {
    return Response.json([...store.keys()].sort((a, b) => a.localeCompare(b)));
  });

  /** Returns the distinct `group` names of all loaded workflows, sorted (editor suggestions). */
  ctx.routes.register("GET", "/meta/groups", async () => {
    const groups = new Set<string>();
    for (const wf of store.values()) {
      if (wf.group) groups.add(wf.group);
    }
    return Response.json([...groups].sort((a, b) => a.localeCompare(b)));
  });

  /**
   * Returns read-only metadata, including docs, for every available workflow
   * step type: the engine-evaluated ones (agent, control flow) followed by the
   * extension-registered ones sorted by type. Backs the `workflow step-types`
   * command, so the agent sees step types of external extensions without a
   * static, hand-maintained list.
   */
  ctx.routes.register("GET", "/meta/step-types", async () => {
    const registered = ctx.stepTypes
      .list()
      .slice()
      .sort((a, b) => a.type.localeCompare(b.type));
    return Response.json([...(await listEngineStepTypes({ hitl: deps.hitlEnabled })), ...registered]);
  });

  /**
   * Validates a workflow definition without persisting it. Returns
   * `{ valid, errors }` where `errors` covers schema, structural (DAG/CF),
   * and per-step custom-step-type config problems.
   *
   * This is the authoritative validation the `workflow write`/`validate`
   * CLI calls before writing, so an invalid custom step config (e.g. a
   * `sandbox-exec` `command` given as an array) is rejected at authoring
   * time rather than surfacing only when the step runs. Custom step config
   * is checked against the registered handler's own TypeBox schema, which
   * the CLI does not have access to locally.
   */
  ctx.routes.register("POST", "/meta/validate", async (reqCtx) => {
    const body = reqCtx.body;
    const errors: string[] = [];

    if (!Value.Check(DagWorkflowDefinitionSchema, body)) {
      for (const e of workflowDefinitionErrors(body)) {
        errors.push(`${e.path || "(root)"}: ${e.message}`);
      }
      return Response.json({ valid: false, errors });
    }

    const def = body as DagWorkflowDefinition;
    for (const e of [...validateDag(def), ...validateCfEdges(def)]) {
      errors.push(e.message);
    }

    // Per-step custom step-type config validation (handler schemas live here,
    // not in the CLI). getDependencyWarnings emits these as warnings; treat
    // config/type problems as hard errors for the validate endpoint.
    for (const w of getDependencyWarnings(def, ctx)) {
      errors.push(`step "${w.stepSlug}" (${w.field}): ${w.message}`);
    }

    return Response.json({ valid: errors.length === 0, errors });
  });

  /**
   * Analyzes an unsaved workflow draft for the editor: resolves its output
   * schemas (for template autocomplete) and collects the same advisory
   * warnings the detail route reports for a saved workflow.
   *
   * Returns `{ valid, outputSchemas, warnings, errors }`, and for a valid
   * definition its `approval`. A draft that is not
   * yet a valid definition (e.g. a half-filled step) still gets best-effort
   * output schemas so autocomplete keeps working; its schema errors go to
   * `errors` (the editor validates those fields itself) and `warnings` is
   * empty. Never responds with an error status.
   */
  ctx.routes.register("POST", "/meta/analyze", async (reqCtx) => {
    const body = reqCtx.body;
    if (!Value.Check(DagWorkflowDefinitionSchema, body)) {
      const errors = workflowDefinitionErrors(body)
        .slice(0, 20)
        .map((e) => `${e.path || "(root)"}: ${e.message}`);
      let outputSchemas: OutputSchemas = { trigger: null, steps: {} };
      const steps = (body as { steps?: unknown } | null)?.steps;
      if (steps !== null && typeof steps === "object") {
        try {
          outputSchemas = buildOutputSchemas(
            body as DagWorkflowDefinition,
            (type, stepDef, schemaCtx) =>
              resolveHandlerOutputSchema(ctx.stepTypes.get(type)?.outputSchema, stepDef, schemaCtx),
            (type) => ctx.triggerTypes.get(type)?.outputSchema,
          ).outputSchemas;
        } catch {
          // Best effort only: keep the empty schemas.
        }
      }
      return Response.json({ valid: false, outputSchemas, warnings: [], errors });
    }
    const triggerRefs = await fetchTriggerRefs(reqCtx.request, ctx.urls.origin, ctx.triggerTypes);
    return Response.json({
      valid: true,
      ...(await analyzeWorkflow(body as DagWorkflowDefinition, triggerRefs)),
      approval: describeApproval(body as DagWorkflowDefinition),
      errors: [],
    });
  });

  /**
   * Returns available trigger refs grouped by trigger type.
   */
  ctx.routes.register("GET", "/meta/triggers", async (reqCtx) => {
    const refs = await fetchTriggerRefs(reqCtx.request, ctx.urls.origin, ctx.triggerTypes);
    return Response.json(Object.fromEntries(Object.entries(refs).map(([type, list]) => [type, list ?? []])));
  });

  /**
   * Lists the connections set up on the Connections page, without secrets:
   * name, type, description, capabilities, plain settings, consumers, and
   * status. Backs the `workflow connections` command.
   */
  ctx.routes.register("GET", "/meta/connections", async () => {
    return Response.json(
      ctx.connections.list().map((c) => ({
        name: c.name,
        type: c.type,
        description: c.description,
        capabilities: c.capabilities,
        config: c.config,
        consumers: c.consumers,
        status: c.status,
        typeAvailable: c.typeAvailable,
      })),
    );
  });

  /**
   * Lists the users and roles a human task or a portal trigger can name, and
   * whether they can answer or start, and the channels assignees are notified
   * through. Users and roles are not open to read, so
   * the route needs `workflows:manage` (`src/web/authorize.ts`). Backs the
   * `workflow assignees` command. 404 while human tasks are disabled.
   */
  ctx.routes.register("GET", "/meta/assignees", async () => {
    const hitl = ctx.internal?.hitl;
    if (!hitl) return Response.json({ error: "Human tasks are disabled (set HITL_ENABLED=true)" }, { status: 404 });
    const response: AssignablesResponse = {
      ...listAssignable(hitl.listPeople()),
      notificationChannels: hitl.notificationChannels(),
    };
    return Response.json(response);
  });

  /**
   * Returns read-only metadata, including docs and payload schema, for every
   * trigger type registered by an extension, sorted by type. Backs the
   * `workflow trigger-types` command; the built-in trigger types are
   * documented in the workflow-writing skill.
   */
  ctx.routes.register("GET", "/meta/trigger-types", async () => {
    const registered = ctx.triggerTypes
      .list()
      .slice()
      .sort((a, b) => a.type.localeCompare(b.type));
    return Response.json(registered);
  });

  /**
   * Infers an outputSchema shorthand for the trigger (`?source=trigger`) or a
   * step (`?source=step&slug=<slug>`) from the newest run with a usable
   * sample. Returns only the inferred types, never the sample values.
   */
  ctx.routes.register("GET", "/meta/infer-schema/:name", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name;
    const wf = store.get(name ?? "");
    if (!wf) return Response.json({ error: "Workflow not found" }, { status: 404 });

    const params = new URL(reqCtx.request.url).searchParams;
    const sourceParam = params.get("source");
    const slug = params.get("slug") ?? "";
    let source: SchemaSampleSource;
    if (sourceParam === "trigger") {
      source = { kind: "trigger" };
    } else if (sourceParam === "step" && wf.steps[slug]) {
      source = { kind: "step", slug };
    } else {
      return Response.json(
        { error: 'Expected "source=trigger" or "source=step&slug=<existing step slug>"' },
        { status: 400 },
      );
    }

    // Newest runs first, a page at a time: the newest usable sample usually sits
    // in the first page, so old run blobs are rarely read.
    let sample: ReturnType<typeof inferSchemaFromRuns> = null;
    for (let offset = 0; !sample; offset += SAMPLE_PAGE_SIZE) {
      const page = dagRunStore.getRecentByWorkflowName(name!, SAMPLE_PAGE_SIZE, offset);
      if (page.length === 0) break;
      sample = inferSchemaFromRuns(page, source);
    }
    if (!sample) {
      return Response.json({ error: "No run with an object-shaped sample found" }, { status: 404 });
    }
    return Response.json(sample);
  });
}
