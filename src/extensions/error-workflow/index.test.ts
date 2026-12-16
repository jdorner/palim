/**
 * Tests for the error-workflow extension: it fires the "job-failed" trigger
 * for failures in the monitored sources, never for failures of runs the
 * trigger started, and re-reads the monitored sources through ctx.config on
 * settings changes, so an EXT_ERROR_WORKFLOW_MONITORED_QUEUES override keeps
 * winning over a value saved in the UI.
 */

import { describe, expect, test } from "bun:test";
import type { ExtensionContext, TriggerTypeDefinition } from "@ext/types";
import { type OutputSchema, walkSchemaPath } from "@shared/workflows";
import { createExtension, JOB_FAILED_TRIGGER, type JobFailedPayload, JobFailedPayloadSchema } from "./index";

type Listener = (event: unknown) => void;
type QueueHandler = (data: { jobId: string; failedReason?: string }) => void;

/**
 * Initializes the extension against a fake context with an "agents" and a
 * "converter:jobs" queue. `config` stands in for what ctx.config.get returns.
 * Each fire() starts one run, named `run-<n>`.
 */
async function start(config: Record<string, unknown>) {
  const listeners = new Map<string, Listener[]>();
  const queueHandlers = new Map<string, QueueHandler>();
  const fired: JobFailedPayload[] = [];
  let trigger: TriggerTypeDefinition | undefined;
  const ctx = {
    log: { info() {}, warn() {}, error() {}, debug() {} },
    config: {
      get: (key: string, fallback?: unknown) => config[key] ?? fallback,
    },
    isEnabled: () => true,
    dynamicItems: { register() {} },
    triggerTypes: {
      register: (type: string, definition: TriggerTypeDefinition) => {
        expect(type).toBe(JOB_FAILED_TRIGGER);
        trigger = definition;
      },
      fire: async (_type: string, payload: JobFailedPayload) => {
        fired.push(payload);
        return [{ workflowRunId: `run-${fired.length}`, jobIds: [] }];
      },
    },
    queues: {
      names: () => ["agents", "converter:jobs"],
      onEvent: (queue: string, _event: string, handler: QueueHandler) => queueHandlers.set(queue, handler),
      offEvent: (queue: string) => queueHandlers.delete(queue),
      getJobLogs: async () => ({ logs: [{ message: "boom", timestamp: 1 }] }),
    },
    events: {
      on: (type: string, listener: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    },
  } as unknown as ExtensionContext;
  const extension = createExtension();
  await extension.initialize(ctx);
  const emit = (type: string, event: unknown) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  /** Lets the fire-and-forget handlers finish. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    emit,
    settle,
    fired,
    trigger: () => trigger,
    subscribed: () => [...queueHandlers.keys()],
    failJob: (queue: string, jobId: string) => queueHandlers.get(queue)?.({ jobId, failedReason: "boom" }),
    shutdown: () => extension.shutdown(),
  };
}

/** A workflow:step_failed event of `workflowRunId`. */
function stepFailed(workflowRunId: string) {
  return {
    type: "workflow:step_failed",
    context: { workflowRunId, workflowName: "nightly", stepSlug: "fetch", jobId: "job-9", error: "timeout" },
  };
}

describe("error-workflow trigger", () => {
  test("registers the trigger type with its payload schema", async () => {
    const e = await start({});
    expect(e.trigger()).toMatchObject({ label: "Job failed" });
    expect(e.trigger()?.outputSchema).toBeDefined();
    expect(e.trigger()?.pausedReason?.()).toBeNull();
    await e.shutdown();
  });

  test("fires for a failed job of a monitored queue, with its logs", async () => {
    const e = await start({ MONITORED_QUEUES: ["agents"] });
    e.failJob("agents", "job-1");
    await e.settle();
    expect(e.fired).toEqual([
      expect.objectContaining({
        source: "agents",
        queueName: "agents",
        failedJobId: "job-1",
        failedReason: "boom",
        jobLogs: [{ message: "boom", timestamp: 1 }],
        workflow: null,
      }),
    ]);
    await e.shutdown();
  });

  test("fires for a failed workflow step, but never for a run it started", async () => {
    const e = await start({});
    e.emit("workflow:step_failed", stepFailed("other-run"));
    await e.settle();
    expect(e.fired).toHaveLength(1);
    expect(e.fired[0]).toMatchObject({
      source: "workflows",
      failedJobId: "job-9",
      failedReason: "timeout",
      workflow: { workflowRunId: "other-run", workflowName: "nightly", stepSlug: "fetch" },
    });

    // run-1 was started by the trigger: its failure must not fire it again.
    e.emit("workflow:step_failed", stepFailed("run-1"));
    await e.settle();
    expect(e.fired).toHaveLength(1);
    await e.shutdown();
  });

  test("ignores workflow steps when workflows are not monitored", async () => {
    const e = await start({ MONITORED_QUEUES: ["agents"] });
    e.emit("workflow:step_failed", stepFailed("other-run"));
    await e.settle();
    expect(e.fired).toHaveLength(0);
    await e.shutdown();
  });

  test("tells why it does not fire when no queue is monitored", async () => {
    const e = await start({ MONITORED_QUEUES: [] });
    expect(e.trigger()?.pausedReason?.()).toContain("Monitored Queues");
    await e.shutdown();
  });
});

describe("error-workflow settings:changed", () => {
  test("switches subscriptions to the sources saved in the settings", async () => {
    const config: Record<string, unknown> = { MONITORED_QUEUES: ["agents"] };
    const e = await start(config);
    expect(e.subscribed()).toEqual(["agents"]);

    // The settings route saves first, then emits; ctx.config then returns the saved value.
    config.MONITORED_QUEUES = ["converter"];
    e.emit("settings:changed", {
      extensionName: "error-workflow",
      values: { monitoredQueues: ["converter"] },
    });

    expect(e.subscribed()).toEqual(["converter:jobs"]);
    await e.shutdown();
  });

  test("an env override keeps winning over sources saved in the UI", async () => {
    // ctx.config resolves EXT_ERROR_WORKFLOW_MONITORED_QUEUES first, so it keeps returning ["agents"].
    const e = await start({ MONITORED_QUEUES: ["agents"] });

    e.emit("settings:changed", {
      extensionName: "error-workflow",
      values: { monitoredQueues: ["converter"] },
    });

    expect(e.subscribed()).toEqual(["agents"]);
    await e.shutdown();
  });
});

describe("error-workflow payload schema", () => {
  test("templates can reach the fields of the nullable workflow object", () => {
    const schema = JobFailedPayloadSchema as unknown as OutputSchema;
    expect(walkSchemaPath(schema, ["workflow", "workflowName"]).resolved).toBe(true);
    expect(walkSchemaPath(schema, ["workflow", "stepSlug"]).resolved).toBe(true);
    expect(walkSchemaPath(schema, ["jobLogs", "0", "message"]).resolved).toBe(true);
  });
});
