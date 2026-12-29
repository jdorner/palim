/**
 * Tests that steps really run in parallel: the run lifecycle on a real
 * (in-memory) queue with the production queue options.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Logger } from "@ext/types";
import { ManagedQueue } from "@src/queue";
import { createWorkflowTestDb } from "@src/test/db";
import { FlowProducer } from "bunqueue/client";
import { DAG_WORKFLOW_STEPS_QUEUE, type DagStepJobData } from "./dagEngine";
import * as dagRunStore from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import * as signalStore from "./signalStore";
import { STEPS_QUEUE_OPTIONS } from "./stepJobs";
import { createWorkflowRuns, type WorkflowRuns } from "./workflowRuns";

/** Branches of the fan-out workflow; far more than a fixed worker count would allow. */
const BRANCHES = Array.from({ length: 30 }, (_, i) => `branch-${i}`);

const step = { type: "test" };
const definitions = [
  {
    name: "fan",
    trigger: { type: "manual" },
    steps: { start: step, ...Object.fromEntries(BRANCHES.map((b) => [b, step])), join: step },
    edges: BRANCHES.flatMap((b) => [
      { from: "start", to: b },
      { from: b, to: "join" },
    ]),
  },
  { name: "quick", trigger: { type: "manual" }, steps: { only: step }, edges: [] },
] as unknown as DagWorkflowDefinition[];

const log = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;

let queue: ManagedQueue<DagStepJobData>;
let flowProducer: FlowProducer;
let runs: WorkflowRuns;
/** What a step does; set per test. */
let execute: (data: DagStepJobData) => Promise<unknown>;

beforeEach(() => {
  const db = createWorkflowTestDb();
  dagRunStore.initDagRunStore(db);
  signalStore.initSignalStore(db);
  execute = async () => "ok";
  queue = new ManagedQueue<DagStepJobData>(DAG_WORKFLOW_STEPS_QUEUE, (job) => execute(job.data), {
    ...STEPS_QUEUE_OPTIONS,
    dataPath: null,
  });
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

const start = async (name: string) => (await runs.start(definitions.find((d) => d.name === name)!, null)).workflowRunId;

/** Waits until a condition holds. */
async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 4000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await Bun.sleep(5);
  }
}

const statusOf = (runId: string) => dagRunStore.get(runId)?.status;

describe("parallel steps", () => {
  test("all branches run at once, and a run beside them is not held up", async () => {
    const gate = Promise.withResolvers<void>();
    const open = new Set<string>();
    execute = async ({ stepSlug }) => {
      if (stepSlug.startsWith("branch-")) {
        open.add(stepSlug);
        await gate.promise;
      }
      return stepSlug;
    };

    const fan = await start("fan");
    await until(() => open.size === BRANCHES.length);

    const quick = await start("quick");
    await until(() => statusOf(quick) === "completed");
    expect(statusOf(fan)).toBe("running");

    gate.resolve();
    await until(() => statusOf(fan) === "completed");
  });

  test("branches that finish together keep all results and start the join once", async () => {
    const joins: string[] = [];
    execute = async ({ stepSlug, workflowRunId }) => {
      if (stepSlug === "join") joins.push(workflowRunId);
      return stepSlug;
    };

    const ids = await Promise.all(Array.from({ length: 10 }, () => start("fan")));
    await until(() => ids.every((id) => statusOf(id) === "completed"));

    expect(joins.toSorted()).toEqual(ids.toSorted());
    for (const id of ids) {
      const results = dagRunStore.get(id)?.stepResults ?? {};
      expect(BRANCHES.map((b) => results[b])).toEqual(BRANCHES);
    }
  });

  test("a failing branch fails the run once and the join never starts", async () => {
    let joined = false;
    execute = async ({ stepSlug }) => {
      if (stepSlug === "join") joined = true;
      if (stepSlug === "branch-7") throw new Error("boom");
      return stepSlug;
    };

    const id = await start("fan");
    await until(() => statusOf(id) === "failed");
    await Bun.sleep(50);

    expect(dagRunStore.get(id)).toMatchObject({ status: "failed", failureReason: "boom" });
    expect(joined).toBe(false);
  });
});
