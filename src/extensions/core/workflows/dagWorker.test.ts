/**
 * Tests for the DAG step worker's template-resolution contract.
 *
 * Regression coverage for a double-resolution bug: the worker used to
 * pre-resolve every string field of a custom step's definition before calling
 * the handler. That defeated handlers (notably sandbox-exec) that rely on
 * receiving RAW `{{...}}` expressions so they can bind each expression safely
 * (e.g. to a shell env var) instead of having a resolved value spliced inline.
 *
 * The worker now passes the raw step definition through; handlers resolve the
 * fields they consume themselves via `ctx.resolveTemplate`.
 *
 * Uses in-memory SQLite for the run store, per project testing conventions.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { StepExecutionContext, StepTypeHandler } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { setIdentityMinter } from "@src/auth";
import { createTestDb } from "@src/test/db";
import { resolveAmbientUserId } from "@src/utils/fetch";
import type { DagStepJobData } from "./dagEngine";
import * as dagRunStore from "./dagRunStore";
import { createDagStepProcessor, type DagStepWorkerDeps } from "./dagWorker";
import { childDispatchDepth } from "./runLineage";

const fakeLog = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
} as unknown as DagStepWorkerDeps["log"];

/** Minimal ExtensionContext stub exposing only what buildDagTemplateContext touches. */
function fakeCtx(): DagStepWorkerDeps["ctx"] {
  return {
    paths: { work: "/tmp/work" },
    internal: undefined,
    skills: { resolve: () => undefined, names: () => [] },
  } as unknown as DagStepWorkerDeps["ctx"];
}

/** A fake queue job carrying the given step definition. */
function fakeJob(stepDef: Record<string, unknown>, workflowRunId: string) {
  const data: DagStepJobData = {
    workflowRunId,
    workflowName: "test-wf",
    stepSlug: "probe-consumer",
    stepDef: stepDef as DagStepJobData["stepDef"],
    allStepDefs: { "probe-consumer": stepDef },
    sessionId: "sess-1",
  };
  return { id: "job-1", data, log: async () => {} } as unknown as Parameters<
    ReturnType<typeof createDagStepProcessor>
  >[0];
}

/** Seeds a run whose `probe` step result is a shell-hostile JSON string. */
function seedRunWithProbeResult(runId: string, probeResult: string): void {
  dagRunStore.create({
    id: runId,
    workflowName: "test-wf",
    status: "running",
    edgeStates: {},
    stepStatuses: {},
    stepResults: { probe: probeResult },
    triggerPayload: null,
    failureReason: null,
  });
}

beforeEach(() => {
  const db = createTestDb();
  dagRunStore.initDagRunStore(db);
});

describe("createDagStepProcessor - custom step template handling", () => {
  test("passes the RAW step definition to the handler (no pre-resolution)", async () => {
    const runId = "run-raw";
    // A JSON string exactly like what music-metadata returns: full of shell
    // metacharacters ({}, [], ", ,) that must NOT be spliced inline.
    const probeJson = JSON.stringify([
      { path: "./mp3/a.mp3", title: "A", track: 1 },
      { path: "./mp3/b.mp3", title: "B", track: 2 },
    ]);
    seedRunWithProbeResult(runId, probeJson);

    let receivedStepDef: Record<string, unknown> | undefined;
    let resolvedInsideHandler: string | undefined;

    const handler: StepTypeHandler = {
      schema: Type.Object({ command: Type.String() }),
      label: "Fake",
      async execute(stepDef, ctx: StepExecutionContext) {
        receivedStepDef = stepDef;
        // The handler resolves the field itself, as real handlers do.
        const { resolved } = await ctx.resolveTemplate(stepDef.command as string);
        resolvedInsideHandler = resolved;
        return { ok: true };
      },
    };

    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };

    const stepDef = {
      slug: "probe-consumer",
      type: "fake",
      command: "printf '%s' {{steps.probe.result}}",
    };

    const processor = createDagStepProcessor(deps);
    await processor(fakeJob(stepDef, runId));

    // The handler must see the RAW template, not a pre-resolved value.
    expect(receivedStepDef?.command).toBe("printf '%s' {{steps.probe.result}}");
    // And when IT resolves the field, it gets the intact JSON string.
    expect(resolvedInsideHandler).toBe(`printf '%s' ${probeJson}`);
  });

  test("a test run asks for secrets as `workflow-test:<name>`, a normal run as `workflow:<name>`", async () => {
    const consumers: string[] = [];
    const ctx = {
      ...fakeCtx(),
      internal: {
        secrets: {
          resolveAs: async (_key: string, consumer: string) => {
            consumers.push(consumer);
            return null;
          },
        },
      },
    } as unknown as DagStepWorkerDeps["ctx"];
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute(_stepDef, stepCtx: StepExecutionContext) {
        await stepCtx.resolveTemplate("{{secret.API_KEY}}");
        return null;
      },
    };
    const processor = createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog, getStepHandler: () => handler });
    for (const testRun of [true, false]) {
      const id = `run-${testRun}`;
      dagRunStore.create({
        id,
        workflowName: "test-wf",
        status: "running",
        edgeStates: {},
        stepStatuses: {},
        stepResults: {},
        triggerPayload: null,
        failureReason: null,
        testRun,
      });
      await processor(fakeJob({ slug: "probe-consumer", type: "fake" }, id));
    }
    expect(new Set(consumers.slice(0, consumers.length / 2))).toEqual(new Set(["workflow-test:test-wf"]));
    expect(new Set(consumers.slice(consumers.length / 2))).toEqual(new Set(["workflow:test-wf"]));
  });

  test("does not mutate non-templated fields", async () => {
    const runId = "run-plain";
    seedRunWithProbeResult(runId, "irrelevant");

    let received: Record<string, unknown> | undefined;
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute(stepDef) {
        received = stepDef;
        return null;
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };

    const stepDef = { slug: "probe-consumer", type: "fake", size: 200, plain: "no templates here" };
    const processor = createDagStepProcessor(deps);
    await processor(fakeJob(stepDef, runId));

    expect(received?.size).toBe(200);
    expect(received?.plain).toBe("no templates here");
  });

  test("returns the handler result value", async () => {
    const runId = "run-result";
    seedRunWithProbeResult(runId, "x");
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute() {
        return { computed: 42 };
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };
    const processor = createDagStepProcessor(deps);
    const result = await processor(fakeJob({ slug: "probe-consumer", type: "fake" }, runId));
    expect(result).toEqual({ computed: 42 });
  });

  test("exposes the step slug and overlays resolveTemplate overrides without mutating run results", async () => {
    const runId = "run-overrides";
    seedRunWithProbeResult(runId, "original");

    let seen: { slug?: string; overridden?: string; plain?: string; shared?: unknown } = {};
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute(_stepDef, ctx: StepExecutionContext) {
        const overridden = await ctx.resolveTemplate("{{steps.probe.result}}", {
          stepResults: { probe: "overridden" },
        });
        const plain = await ctx.resolveTemplate("{{steps.probe.result}}");
        seen = {
          slug: ctx.stepSlug,
          overridden: overridden.resolved,
          plain: plain.resolved,
          shared: ctx.stepResults?.probe,
        };
        return null;
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };
    const processor = createDagStepProcessor(deps);
    await processor(fakeJob({ slug: "probe-consumer", type: "fake" }, runId));

    expect(seen).toEqual({ slug: "probe-consumer", overridden: "overridden", plain: "original", shared: "original" });
  });

  test("throws when no handler is registered for the step type", async () => {
    const runId = "run-nohandler";
    seedRunWithProbeResult(runId, "x");
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => undefined,
    };
    const processor = createDagStepProcessor(deps);
    await expect(processor(fakeJob({ slug: "probe-consumer", type: "unknown" }, runId))).rejects.toThrow(
      'No handler registered for step type "unknown"',
    );
  });
});

describe("createDagStepProcessor - initiator identity", () => {
  afterEach(() => {
    setIdentityMinter(() => null);
  });

  test("refuses the step without running the handler when the initiator is disabled/deleted", async () => {
    const runId = "run-disabled-initiator";
    seedRunWithProbeResult(runId, "x");
    setIdentityMinter((userId) => (userId === "disabled-user" ? null : `tok-${userId}`));

    let ran = false;
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute() {
        ran = true;
        return null;
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };
    const processor = createDagStepProcessor(deps);
    const job = fakeJob({ slug: "probe-consumer", type: "fake" }, runId);
    job.data.initiatorUserId = "disabled-user";

    await expect(processor(job)).rejects.toThrow(/disabled, deleted/);
    expect(ran).toBe(false);
  });

  test("runs the step when the initiator is active", async () => {
    const runId = "run-active-initiator";
    seedRunWithProbeResult(runId, "x");
    setIdentityMinter((userId) => `tok-${userId}`);

    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute() {
        return "ok";
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };
    const processor = createDagStepProcessor(deps);
    const job = fakeJob({ slug: "probe-consumer", type: "fake" }, runId);
    job.data.initiatorUserId = "active-user";

    expect(await processor(job)).toBe("ok");
  });

  test("exposes the initiator to the handler so dispatched workflows inherit it", async () => {
    const runId = "run-inherit-initiator";
    seedRunWithProbeResult(runId, "x");
    setIdentityMinter((userId) => `tok-${userId}`);

    let seenUserId: string | undefined;
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute() {
        await Promise.resolve();
        seenUserId = resolveAmbientUserId();
        return null;
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };
    const processor = createDagStepProcessor(deps);
    const job = fakeJob({ slug: "probe-consumer", type: "fake" }, runId);
    job.data.initiatorUserId = "alice";

    await processor(job);
    expect(seenUserId).toBe("alice");
  });
});

describe("createDagStepProcessor - agent outputSchema", () => {
  /** Context whose agent answers from a queue and records the user messages it got. */
  function agentCtx(answers: string[]) {
    const prompts: string[] = [];
    const ctx = {
      ...fakeCtx(),
      tools: { names: () => [] },
      sessions: {
        append: (_id: string, msg: { content: string }) => {
          prompts.push(msg.content);
        },
      },
      agent: { run: async () => ({ answer: answers.shift() ?? "" }) },
    } as unknown as DagStepWorkerDeps["ctx"];
    return { ctx, prompts };
  }

  const agentStep = { type: "agent", prompt: "Classify it.", outputSchema: { category: "string" } };

  test("asks for JSON and stores the parsed object", async () => {
    seedRunWithProbeResult("run-agent-json", "x");
    const { ctx, prompts } = agentCtx(['```json\n{"category":"ad"}\n```']);
    const processor = createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog });
    expect(await processor(fakeJob(agentStep, "run-agent-json"))).toEqual({ category: "ad" });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toStartWith("Classify it.\n\n");
    expect(prompts[0]).toContain('{"category":"string"}');
  });

  test("repairs once, then succeeds", async () => {
    seedRunWithProbeResult("run-agent-repair", "x");
    const { ctx, prompts } = agentCtx(["It is an ad.", '{"category":"ad"}']);
    const processor = createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog });
    expect(await processor(fakeJob(agentStep, "run-agent-repair"))).toEqual({ category: "ad" });
    expect(prompts[1]).toContain("the answer contains no JSON object");
  });

  test("fails the step after a second mismatch", async () => {
    seedRunWithProbeResult("run-agent-fail", "x");
    const { ctx } = agentCtx(["nope", '{"category":1}']);
    const processor = createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog });
    await expect(processor(fakeJob(agentStep, "run-agent-fail"))).rejects.toThrow(
      'outputSchema: "category" must be a string, got number',
    );
  });

  test("without outputSchema the answer stays text and the prompt is unchanged", async () => {
    seedRunWithProbeResult("run-agent-text", "x");
    const { ctx, prompts } = agentCtx(['{"category":"ad"}']);
    const processor = createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog });
    expect(await processor(fakeJob({ type: "agent", prompt: "Classify it." }, "run-agent-text"))).toBe(
      '{"category":"ad"}',
    );
    expect(prompts).toEqual(["Classify it."]);
  });
});

describe("createDagStepProcessor - missing field of the loop variable", () => {
  /** A job for the only pass of a loop over one mail without a sender, and what it logs. */
  function loopJob(stepDef: Record<string, unknown>) {
    dagRunStore.create({
      id: "run-loop",
      workflowName: "test-wf",
      status: "running",
      edgeStates: {},
      stepStatuses: {},
      stepResults: { loop: { items: [{ subject: "Hi" }], cursor: 0, as: "mail" } },
      triggerPayload: null,
      failureReason: null,
    });
    const job = fakeJob(stepDef, "run-loop");
    const logged: string[] = [];
    job.data.iteratorSlug = "loop";
    job.log = async (line: string) => void logged.push(line);
    return { job, logged };
  }

  const NOTICE = 'Template notice: The current element has no "sender", used as empty: mail.sender';

  test("an agent step logs it and runs with an empty value", async () => {
    const prompts: string[] = [];
    const ctx = {
      ...fakeCtx(),
      tools: { names: () => [] },
      sessions: { append: (_id: string, msg: { content: string }) => void prompts.push(msg.content) },
      agent: { run: async () => ({ answer: "done" }) },
    } as unknown as DagStepWorkerDeps["ctx"];
    const { job, logged } = loopJob({ type: "agent", prompt: "From [{{mail.sender}}]: {{mail.subject}}" });

    const result = await createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog })(job);

    expect(result).toBe("done");
    expect(prompts).toEqual(["From []: Hi"]);
    expect(logged).toContain(NOTICE);
  });

  test("a step handler gets no warning; the notice is in the job log", async () => {
    let seen: unknown;
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute(_stepDef, ctx: StepExecutionContext) {
        seen = await ctx.resolveTemplate("[{{mail.sender}}]");
        return null;
      },
    };
    const { job, logged } = loopJob({ type: "fake" });

    await createDagStepProcessor({
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    })(job);

    expect(seen).toEqual({ resolved: "[]", warnings: [] });
    expect(logged).toContain(NOTICE);
  });
});

describe("createDagStepProcessor - secrets", () => {
  /** Runs a custom step that resolves `template` and returns what it got. */
  async function resolveInStep(template: string, ctx: DagStepWorkerDeps["ctx"]) {
    seedRunWithProbeResult("run-secret", "x");
    let result: { resolved: string; warnings: string[] } | undefined;
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute(_stepDef, stepCtx: StepExecutionContext) {
        result = await stepCtx.resolveTemplate(template);
        return null;
      },
    };
    const deps: DagStepWorkerDeps = { ctx, emitEvent: () => {}, log: fakeLog, getStepHandler: () => handler };
    await createDagStepProcessor(deps)(fakeJob({ slug: "probe-consumer", type: "fake" }, "run-secret"));
    return result!;
  }

  test("without a vault a secret stays literal with a warning, never an empty credential", async () => {
    const { resolved, warnings } = await resolveInStep("Bearer {{secret.TOKEN}}", fakeCtx());

    expect(resolved).toBe("Bearer {{secret.TOKEN}}");
    expect(warnings.join("\n")).toContain("secret.TOKEN");
  });

  test("with a vault a secret resolves for the workflow consumer", async () => {
    const consumers: string[] = [];
    const ctx = {
      ...fakeCtx(),
      internal: {
        secrets: {
          resolveAs: async (name: string, consumer: string) => {
            consumers.push(consumer);
            return name === "TOKEN" ? "s3cret" : null;
          },
        },
      },
    } as unknown as DagStepWorkerDeps["ctx"];

    expect((await resolveInStep("Bearer {{secret.TOKEN}}", ctx)).resolved).toBe("Bearer s3cret");
    expect(consumers).toEqual(["workflow:test-wf"]);
  });
});

describe("createDagStepProcessor - run lineage", () => {
  test("a step executes in its run's scope, so runs it starts are one deeper", async () => {
    dagRunStore.create({
      id: "run-deep",
      workflowName: "test-wf",
      status: "running",
      edgeStates: {},
      stepStatuses: {},
      stepResults: {},
      triggerPayload: null,
      failureReason: null,
      dispatchDepth: 4,
    });
    let depthOfChild: number | undefined;
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute() {
        await Bun.sleep(1);
        depthOfChild = childDispatchDepth("child");
        return null;
      },
    };
    const deps: DagStepWorkerDeps = {
      ctx: fakeCtx(),
      emitEvent: () => {},
      log: fakeLog,
      getStepHandler: () => handler,
    };

    await createDagStepProcessor(deps)(fakeJob({ slug: "probe-consumer", type: "fake" }, "run-deep"));

    expect(depthOfChild).toBe(5);
  });
});

describe("createDagStepProcessor - resolveConnection", () => {
  /**
   * Runs one custom step whose handler resolves a connection.
   *
   * @param connection - What `ctx.connections.get` returns
   * @param capabilities - Capabilities the handler asks for
   * @returns The consumer the connection was resolved for, or the error message
   */
  async function resolveWith(
    connection: { type: string; capabilities: string[]; typeAvailable: boolean } | null,
    capabilities: string[],
  ): Promise<string> {
    const runId = `run-conn-${crypto.randomUUID()}`;
    seedRunWithProbeResult(runId, "x");
    const ctx = {
      ...fakeCtx(),
      connections: {
        get: () => connection,
        resolve: async (_name: string, options: { consumer: string }) => ({ consumer: options.consumer }),
      },
    } as unknown as DagStepWorkerDeps["ctx"];
    let outcome = "";
    const handler: StepTypeHandler = {
      schema: Type.Object({}),
      label: "Fake",
      async execute(_stepDef, stepCtx: StepExecutionContext) {
        try {
          const resolved = (await stepCtx.resolveConnection!("api", capabilities)) as unknown as { consumer: string };
          outcome = resolved.consumer;
        } catch (err) {
          outcome = (err as Error).message;
        }
        return null;
      },
    };
    await createDagStepProcessor({ ctx, emitEvent: () => {}, log: fakeLog, getStepHandler: () => handler })(
      fakeJob({ slug: "probe-consumer", type: "fake" }, runId),
    );
    return outcome;
  }

  test("resolves as the step's workflow", async () => {
    expect(await resolveWith({ type: "http", capabilities: ["http"], typeAvailable: true }, ["http"])).toBe(
      "workflow:test-wf",
    );
  });

  test("refuses a missing connection and one without the capability", async () => {
    expect(await resolveWith(null, ["http"])).toContain('Connection "api" not found');
    expect(await resolveWith({ type: "imap", capabilities: ["imap"], typeAvailable: true }, ["http"])).toContain(
      "it lacks http",
    );
  });
});
