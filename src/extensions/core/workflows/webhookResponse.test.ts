/**
 * Tests for webhook calls that a workflow answers: the run lifecycle on a real
 * (in-memory) queue, the `webhook-response` step, the call's state, and the
 * editor warnings.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Logger, StepExecutionContext } from "@ext/types";
import { ManagedQueue } from "@src/queue";
import { createWorkflowTestDb } from "@src/test/db";
import type { WebhookCallOutcome } from "@src/web/webhookWorkflows";
import { FlowProducer } from "bunqueue/client";
import { DAG_WORKFLOW_STEPS_QUEUE, type DagStepJobData } from "./dagEngine";
import * as dagRunStore from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import { STEPS_QUEUE_OPTIONS } from "./stepJobs";
import { workflowWebhookCalls } from "./webhookCallSchema";
import { answerCall, callState } from "./webhookCalls";
import { createWebhookResponseHandler, createWebhookWorkflows, getWebhookResponseWarnings } from "./webhookResponse";
import { createWorkflowRuns, type WorkflowRuns } from "./workflowRuns";

const work = { type: "test" };
const reply = { type: "webhook-response", body: '{"ok":1}' };

/** A workflow on the webhook `hook` that runs its steps one after another. */
function chain(name: string, steps: Record<string, unknown>, trigger: unknown = { type: "webhook", ref: "hook" }) {
  const slugs = Object.keys(steps);
  const edges = slugs.slice(1).map((to, i) => ({ from: slugs[i], to }));
  return { name, trigger, steps, edges } as unknown as DagWorkflowDefinition;
}

const log = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;
const handler = createWebhookResponseHandler();

let db: ReturnType<typeof createWorkflowTestDb>;
let queue: ManagedQueue<DagStepJobData>;
let flowProducer: FlowProducer;
let runs: WorkflowRuns;
let definitions: DagWorkflowDefinition[];
/** What the `test` steps do; set per test. */
let execute: (data: DagStepJobData) => Promise<unknown>;

/** Runs a `webhook-response` step with templates left as they are. */
function respond(stepDef: Record<string, unknown>, workflowRunId: string, logs: string[] = []) {
  return handler.execute(stepDef, {
    workflowRunId,
    resolveTemplate: async (text: string) => ({ resolved: text, warnings: [] }),
    jobLog: async (line: string) => void logs.push(line),
  } as unknown as StepExecutionContext) as Promise<{ answered: boolean; headers: Record<string, string> }>;
}

beforeEach(() => {
  db = createWorkflowTestDb();
  execute = async () => "ok";
  queue = new ManagedQueue<DagStepJobData>(
    DAG_WORKFLOW_STEPS_QUEUE,
    (job) =>
      job.data.stepDef.type === "webhook-response"
        ? respond(job.data.stepDef as unknown as Record<string, unknown>, job.data.workflowRunId)
        : execute(job.data),
    { ...STEPS_QUEUE_OPTIONS, dataPath: null },
  );
  flowProducer = new FlowProducer({ embedded: true });
  let sessions = 0;
  runs = createWorkflowRuns({
    stepsQueue: queue,
    flowProducer,
    sessionFactory: { create: () => ({ id: `sess-${++sessions}` }) } as never,
    log,
    broadcast() {},
    emitEvent() {},
    getWorkflowDefinition: (name) => definitions.find((d) => d.name === name),
    selectManualStart: (name) => {
      const definition = definitions.find((d) => d.name === name);
      return definition ? { ok: true, definition, testRun: false } : { ok: false, reason: "not_found" };
    },
    hitl: undefined,
  });
});

afterEach(async () => {
  runs.dispose();
  await queue.close();
  flowProducer.close();
});

/** The workflows side of the receiver, starting every definition for any webhook. */
const workflows = () =>
  createWebhookWorkflows({
    workflowsFor: () => definitions,
    dispatch: async (call, runIds) => {
      for (const wf of definitions) await runs.start(wf, call.payload, undefined, { runId: runIds.get(wf.name) });
    },
  });

const receive = (timeoutMs = 4000, signal?: AbortSignal) =>
  workflows().receive({ slug: "hook", payload: {}, timeoutMs, signal });

/** Narrows an outcome to a call a workflow answers. */
function asCall(outcome: WebhookCallOutcome) {
  if (outcome.kind !== "call") throw new Error("expected a call");
  return outcome;
}

/** Waits until a condition holds. */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await Bun.sleep(5);
  }
}

describe("receiving a call", () => {
  test("without a response step the call is accepted before the runs finish", async () => {
    definitions = [chain("plain", { a: work })];
    expect(workflows().answers("hook")).toBe(false);
    expect(await receive()).toEqual({ kind: "accepted" });
    await until(() => dagRunStore.getAll().some((r) => r.status === "completed"));
    expect(db.select().from(workflowWebhookCalls).all()).toEqual([]);
  });

  test("the answer is returned while later steps still run", async () => {
    const gate = Promise.withResolvers<void>();
    definitions = [chain("answering", { reply, later: work })];
    execute = () => gate.promise;
    expect(workflows().answers("hook")).toBe(true);

    const { state, runId } = asCall(await receive());
    expect(state).toEqual({
      kind: "answered",
      response: { status: 200, headers: { "content-type": "application/json" }, body: '{"ok":1}' },
    });
    expect(dagRunStore.get(runId)?.status).toBe("running");
    gate.resolve();
    await until(() => dagRunStore.get(runId)?.status === "completed");
  });

  test("after the time limit the call is running, and its token leads to the answer", async () => {
    const gate = Promise.withResolvers<void>();
    definitions = [chain("slow", { wait: work, reply })];
    execute = () => gate.promise;

    const { state, token, runId } = asCall(await receive(30));
    expect(state).toEqual({ kind: "running" });
    expect(callState(token)).toEqual({ kind: "running" });
    gate.resolve();
    await until(() => dagRunStore.get(runId)?.status === "completed");
    expect(callState(token)).toMatchObject({ kind: "answered", response: { body: '{"ok":1}' } });
    expect(callState("other")).toBeNull();
    // The database alone does not give access to the answer.
    expect(JSON.stringify(db.select().from(workflowWebhookCalls).all())).not.toContain(token);
  });

  test("a disconnected caller ends the wait, not the run", async () => {
    const gate = Promise.withResolvers<void>();
    definitions = [chain("left", { wait: work, reply })];
    execute = () => gate.promise;
    const caller = new AbortController();
    const call = receive(60_000, caller.signal);
    await until(() => dagRunStore.getAll().length === 1);
    caller.abort();
    const { state, runId } = asCall(await call);
    expect(state).toEqual({ kind: "running" });
    gate.resolve();
    await until(() => dagRunStore.get(runId)?.status === "completed");
  });

  test("a run that fails before the step reports only the failure", async () => {
    definitions = [chain("failing", { wait: work, reply })];
    execute = async () => {
      throw new Error("internal detail");
    };
    expect(asCall(await receive()).state).toEqual({ kind: "failed" });
  });

  test("a run that ends without reaching the step leaves the call unanswered", async () => {
    const branching = chain("branching", {
      check: { type: "if", condition: { ref: "{{trigger.payload.yes}}", eq: "1" } },
      reply,
      other: work,
    });
    branching.edges = [
      { from: "check", to: "reply", branch: "then" },
      { from: "check", to: "other", branch: "else" },
    ];
    definitions = [branching];
    expect(asCall(await receive()).state).toEqual({ kind: "unanswered" });
  });

  test("only the first response step answers", async () => {
    definitions = [chain("twice", { reply, again: { ...reply, body: "second" } })];
    const { runId, token } = asCall(await receive());
    await until(() => dagRunStore.get(runId)?.status === "completed");
    expect(callState(token)).toMatchObject({ response: { body: '{"ok":1}' } });
    expect(dagRunStore.get(runId)?.stepResults).toMatchObject({
      reply: { answered: true },
      again: { answered: false },
    });
  });

  test("with two answering workflows a failed one does not hide the other's answer", async () => {
    const gate = Promise.withResolvers<void>();
    definitions = [chain("bad", { x: work, reply }), chain("good", { y: work, reply })];
    execute = async ({ stepSlug }) => {
      if (stepSlug === "x") throw new Error("boom");
      await gate.promise;
    };
    const call = receive();
    await until(() => dagRunStore.getAll().some((r) => r.status === "failed"));
    gate.resolve();
    expect(asCall(await call).state.kind).toBe("answered");
  });

  test("deleting the run ends the wait and removes the call", async () => {
    definitions = [chain("waiting", { pause: { type: "waitFor", event: "go" }, reply })];
    const call = receive(60_000);
    await until(() => dagRunStore.getAll()[0]?.status === "waiting-signal");
    const runId = dagRunStore.getAll()[0]!.id;
    runs.forget(new Map([[runId, "waiting"]]));
    const { state, token } = asCall(await call);
    expect(state).toEqual({ kind: "failed" });
    expect(callState(token)).toBeNull();
    expect(db.select().from(workflowWebhookCalls).all()).toEqual([]);
  });
});

describe("webhook-response step", () => {
  test("completes without a call, as in a manual run", async () => {
    const logs: string[] = [];
    expect(await respond({ status: 201, body: "hi" }, "no-run", logs)).toEqual({
      answered: false,
      status: 201,
      headers: { "content-type": "text/plain; charset=utf-8" },
      body: "hi",
    } as never);
    expect(logs[0]).toContain("No webhook call waits");
    expect(answerCall("no-run", { status: 200, headers: {}, body: "" })).toBe("no-call");
  });

  test("keeps the step's content type and drops headers the server owns", async () => {
    const logs: string[] = [];
    const { headers } = await respond(
      { headers: { "Content-Type": "text/html", "Set-Cookie": "a=b", "X-Id": "7" }, body: "{}" },
      "no-run",
      logs,
    );
    expect(headers).toEqual({ "content-type": "text/html", "x-id": "7" });
    expect(logs[0]).toContain("Set-Cookie");
  });

  test.each([[{ status: 100 }], [{ status: "200" }], [{ headers: { "bad name": "x" } }], [{ headers: { a: "x\ny" } }]])(
    "fails on %p",
    async (config) => {
      await expect(respond(config, "no-run")).rejects.toThrow();
    },
  );
});

describe("getWebhookResponseWarnings", () => {
  const messages = (wf: DagWorkflowDefinition, loaded: DagWorkflowDefinition[] = []) =>
    getWebhookResponseWarnings(wf, loaded).map((w) => `${w.stepSlug}: ${w.message}`);

  test("is silent for a webhook workflow that answers directly, and for others without the step", () => {
    const wf = chain("ok", { work, reply });
    expect(messages(wf, [wf, chain("no-reply", { work })])).toEqual([]);
    expect(messages(chain("manual", { work }, { type: "manual" }))).toEqual([]);
  });

  test("warns when no webhook starts the workflow", () => {
    expect(messages(chain("manual", { reply }, { type: "manual" }))[0]).toContain('trigger is "manual"');
  });

  test("warns about a wait before the response, not after it", () => {
    const pause = { type: "waitFor", event: "go" };
    expect(messages(chain("late", { pause, work, reply }))[0]).toContain('reply: Step "pause" waits before');
    expect(messages(chain("fine", { reply, pause }))).toEqual([]);
  });

  test("warns about another active workflow that answers the same webhook", () => {
    const wf = chain("one", { reply });
    const other = chain("two", { reply });
    expect(messages(wf, [wf, other])[0]).toContain('also answered by "two"');
    expect(messages(wf, [chain("elsewhere", { reply }, { type: "webhook", ref: "x" })])).toEqual([]);
  });
});
