/**
 * Tests for the `humanTask` workflow node: task creation, answers resuming
 * the run, manager cancellation, timeouts, and the built-in output schema.
 *
 * Uses in-memory SQLite with the real HITL service and the real workflow
 * coordinator.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HumanTaskUserRef } from "@shared/portal";
import {
  createHitlService,
  type HitlDirectory,
  type HitlService,
  type HitlViewer,
  TaskStore,
  workDirTaskFiles,
} from "@src/hitl";
import { createWorkflowTestDb } from "@src/test/db";
import { type DagCoordinatorDeps, handleDagStepCompletion, signalTimeoutDeps, startRun } from "./dagCoordinator";
import * as dagRunStore from "./dagRunStore";
import { edgeId } from "./dagRunStore";
import { humanTaskOutputSchema } from "./humanTask";
import { cancelRunTasks, installHumanTaskSource } from "./humanTaskSource";
import type { DagHumanTaskStep, DagWorkflowDefinition } from "./schemas";
import { deliverSignal } from "./signalDelivery";
import * as signalStore from "./signalStore";
import * as signalTimers from "./signalTimers";

const USERS: Record<string, HumanTaskUserRef> = {
  "u-alice": { id: "u-alice", username: "alice", displayName: "Alice" },
  "u-admin": { id: "u-admin", username: "admin", displayName: null },
};
/** Whether the directory reports that an assignee can answer. */
let assigneesCanAnswer = true;
const directory: HitlDirectory = {
  findUserIdByUsername: (name) => Object.values(USERS).find((u) => u.username === name)?.id ?? null,
  roleExists: (name) => name === "accounting",
  describeUser: (id) => USERS[id] ?? null,
  anyCanAnswer: () => assigneesCanAnswer,
  listPeople: () => ({ users: [], roles: [] }),
};
const alice: HitlViewer = { userId: "u-alice", roleNames: [], canManage: false };
const admin: HitlViewer = { userId: "u-admin", roleNames: [], canManage: true };

/** The approval workflow under test. */
function approvalDef(review: Partial<DagHumanTaskStep> = {}): DagWorkflowDefinition {
  return {
    name: "invoice-approval",
    trigger: { type: "manual" },
    steps: {
      extract: { type: "agent", prompt: "extract" },
      review: {
        type: "humanTask",
        title: "Approve invoice {{trigger.payload.number}}",
        body: "Amount: {{steps.extract.result}}",
        context: { invoice: "{{trigger.payload.number}}", run: "{{run.id}}" },
        assignees: { users: ["alice"] },
        form: { type: "object", properties: { costCenter: { type: "string" } }, required: ["costCenter"] },
        ...review,
      } as DagHumanTaskStep,
      book: { type: "agent", prompt: "book" },
    },
    edges: [
      { from: "extract", to: "review" },
      { from: "review", to: "book" },
    ],
  };
}

let service: HitlService;
let uninstall: () => void;

/** Coordinator deps that record dispatched step slugs. */
function createDeps(def: DagWorkflowDefinition): DagCoordinatorDeps & { dispatched: string[] } {
  const dispatched: string[] = [];
  let n = 0;
  return {
    dispatched,
    flowProducer: {
      add: async (job: any) => {
        dispatched.push(job.data.stepSlug);
        return { job: { id: `job-${++n}` } };
      },
    } as any,
    sessionFactory: { create: () => ({ id: `s-${Date.now()}` }) },
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as any,
    broadcast: () => {},
    getWorkflowDefinition: (name) => (name === def.name ? def : undefined),
    cancelJob: async () => {},
    hitl: hitlApi(),
  };
}

/** Creates a run and completes `extract` so `review` is reached. */
async function reachReview(def: DagWorkflowDefinition, deps: DagCoordinatorDeps) {
  const edgeStates: Record<string, dagRunStore.EdgeState> = {};
  for (const e of def.edges) edgeStates[edgeId(e.from, e.to, e.branch)] = "pending";
  const stepStatuses: Record<string, dagRunStore.StepStatus> = {};
  for (const slug of Object.keys(def.steps)) stepStatuses[slug] = "pending";
  const run = dagRunStore.create({
    id: crypto.randomUUID(),
    workflowName: def.name,
    status: "running",
    edgeStates,
    stepStatuses,
    stepResults: {},
    triggerPayload: { number: "INV-42" },
    failureReason: null,
    createdByUserId: "u-admin",
  });
  dagRunStore.updateStepStatus(run.id, "extract", "running");
  await handleDagStepCompletion(run.id, "extract", "120 EUR", "job-extract", deps);
  return run;
}

const settle = () => Bun.sleep(5);

beforeEach(() => {
  assigneesCanAnswer = true;
  const db = createWorkflowTestDb();
  service = createHitlService({ store: new TaskStore(db as never), directory });
});

afterEach(() => {
  uninstall?.();
  signalTimers.cleanup();
});

/** The service as the extension context hands it out. */
function hitlApi() {
  return { ...service, registerChannel: () => () => {}, notificationChannels: () => [] };
}

function install(deps: DagCoordinatorDeps) {
  uninstall = installHumanTaskSource({
    hitl: hitlApi(),
    coordinatorDeps: deps,
    inFlightJobIds: async () => [],
    log: deps.log,
  });
}

describe("humanTask node", () => {
  test("creates a task with resolved templates and parks the step on an instance signal", async () => {
    const def = approvalDef();
    const deps = createDeps(def);
    install(deps);

    const run = await reachReview(def, deps);

    const after = dagRunStore.get(run.id)!;
    expect(after.stepStatuses.review).toBe("waiting-signal");
    expect(after.status).toBe("waiting-signal");
    const signal = signalStore.getWaitingForStep(run.id, "review")!;
    expect(signal).toMatchObject({ scope: "instance", source: "humanTask", event: "hitl.task" });

    const [task] = service.listOpenBySource("workflow", run.id);
    expect(task).toMatchObject({
      title: "Approve invoice INV-42",
      body: "Amount: 120 EUR",
      context: { invoice: "INV-42", run: run.id },
      createdBy: "u-admin",
      assignees: { users: ["u-alice"], roles: [] },
      source: { kind: "workflow", id: run.id, ref: { runId: run.id, stepSlug: "review", signalId: signal.id } },
    });
    expect(deps.dispatched).not.toContain("book");
  });

  describe("inside a loop", () => {
    /** Runs a loop over one invoice whose body is the `review` task. */
    async function reviewInLoop(invoice: Record<string, unknown>, review: Partial<DagHumanTaskStep> = {}) {
      const def = {
        name: "loop-approval",
        trigger: { type: "manual" },
        steps: {
          invoices: { type: "iterator", items: "{{trigger.payload}}", as: "invoice" },
          review: {
            type: "humanTask",
            title: "Approve {{invoice.number}}",
            body: "Note: {{invoice.note}}",
            assignees: { users: ["{{invoice.owner}}"] },
            ...review,
          },
          reviewed: { type: "aggregator", iterator: "invoices" },
        },
        edges: [
          { from: "invoices", to: "review", branch: "each" },
          { from: "review", to: "reviewed" },
        ],
      } as DagWorkflowDefinition;
      const deps = createDeps(def);
      const logged: string[] = [];
      deps.log = { ...deps.log, info: (message: string) => void logged.push(message) } as never;
      const { workflowRunId } = await startRun(def, [invoice], deps);
      return {
        run: dagRunStore.get(workflowRunId)!,
        tasks: service.listOpenBySource("workflow", workflowRunId),
        logged,
      };
    }

    test("the task shows the current element; a missing field is empty and logged", async () => {
      const { run, tasks, logged } = await reviewInLoop({ number: "INV-7", owner: "alice" });
      expect(run.status).toBe("waiting-signal");
      expect(tasks).toMatchObject([{ title: "Approve INV-7", body: "Note: ", assignees: { users: ["u-alice"] } }]);
      expect(logged).toContain(
        `Template notice for step "review" in run ${run.id}: The current element has no "note", used as empty: invoice.note`,
      );
    });

    test("an element without the assignee field fails the step instead of creating a task for nobody", async () => {
      const { run, tasks } = await reviewInLoop({ number: "INV-7" });
      expect(run.status).toBe("failed");
      expect(run.failureReason).toContain('The current element has no "owner"');
      expect(tasks).toEqual([]);
    });
  });

  test("dueIn sets the due time and the reminder; a timeout alone sets only the due time", async () => {
    const due: unknown[] = [];
    service.subscribe((change) => change.type === "due" && due.push(change.task.title));

    const timedOnly = approvalDef({ timeout: 60_000 });
    const first = await reachReview(timedOnly, createDeps(timedOnly));
    const [timed] = service.listOpenBySource("workflow", first.id);
    expect(timed!.dueAt! - timed!.createdAt).toBeWithin(59_000, 60_001);

    const def = approvalDef({ dueIn: 1000, timeout: 60_000, title: "Due soon" });
    const run = await reachReview(def, createDeps(def));
    const [task] = service.listOpenBySource("workflow", run.id);
    expect(task!.dueAt! - task!.createdAt).toBeWithin(900, 1001);
    service.startReminders();
    await Bun.sleep(1050);
    service.stopReminders();
    expect(due).toEqual(["Due soon"]);
    expect(dagRunStore.get(run.id)!.status).toBe("waiting-signal");
  });

  test("the assignees are notified unless the step turns it off", async () => {
    for (const [step, expected] of [
      [{}, true],
      [{ notify: false }, false],
    ] as const) {
      const def = approvalDef(step);
      const run = await reachReview(def, createDeps(def));
      expect(service.listOpenBySource("workflow", run.id)[0]!.notify).toBe(expected);
    }
  });

  test("a task no assignee can answer is created anyway, with a warning in the log", async () => {
    const def = approvalDef();
    const deps = createDeps(def);
    const warnings: string[] = [];
    deps.log = { ...deps.log, warn: (message: string) => void warnings.push(message) } as never;
    install(deps);

    await reachReview(def, deps);
    expect(warnings).toEqual([]);

    assigneesCanAnswer = false;
    const run = await reachReview(def, deps);
    const [task] = service.listOpenBySource("workflow", run.id);
    expect(dagRunStore.get(run.id)!.status).toBe("waiting-signal");
    expect(warnings).toEqual([expect.stringContaining(`no assignee of task ${task!.id} can answer it`)]);
  });

  test("resolves the templates of initial and warns about values that do not fit", async () => {
    const form = {
      version: 1,
      schema: { type: "object", properties: { number: { type: "string" }, amount: { type: "number" } } },
      initial: { number: "{{trigger.payload.number}}", amount: "{{steps.extract.result}}" },
    };
    const def = approvalDef({ form });
    const deps = createDeps(def);
    const warnings: string[] = [];
    deps.log = { ...deps.log, warn: (message: string) => void warnings.push(message) } as never;
    install(deps);
    const run = await reachReview(def, deps);

    const [task] = service.listOpenBySource("workflow", run.id);
    expect(task!.form).toMatchObject({ initial: { number: "INV-42", amount: "120 EUR" } });
    expect(warnings).toEqual([expect.stringContaining('prefilled value "120 EUR" does not fit field "amount"')]);
  });

  test("takes texts and assignees from variables", async () => {
    const def = approvalDef({ title: "Approve for {{var.TEAM}}", assignees: { users: ["{{var.APPROVERS}}"] } });
    const values: Record<string, string> = { TEAM: "Accounting", APPROVERS: "alice" };
    const deps = {
      ...createDeps(def),
      variables: { has: (key: string) => key in values, resolve: (key: string) => values[key] ?? null },
    };
    install(deps);
    const run = await reachReview(def, deps);

    expect(service.listOpenBySource("workflow", run.id)).toMatchObject([
      { title: "Approve for Accounting", assignees: { users: ["u-alice"] } },
    ]);
  });

  test("fails the step when initial refers to a secret or env", async () => {
    const form = {
      version: 1,
      schema: { type: "object", properties: { key: { type: "string" } } },
      initial: { key: "{{secret.API_KEY}}" },
    };
    const def = approvalDef({ form });
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);

    expect(service.listOpenBySource("workflow", run.id)).toEqual([]);
    expect(dagRunStore.get(run.id)!.stepStatuses.review).toBe("failed");
  });

  test("resolves the layout and fixes the files it shows; a missing file fails the step", async () => {
    const work = await mkdtemp(path.join(tmpdir(), "palim-human-task-"));
    try {
      await Bun.write(path.join(work, "receipts/INV-42.jpg"), "jpeg");
      service = createHitlService({
        store: new TaskStore(createWorkflowTestDb() as never),
        directory,
        files: workDirTaskFiles(work),
      });
      const layoutDef = (file: string) =>
        approvalDef({
          form: {
            version: 1,
            schema: { type: "object", properties: { amount: { type: "number" } } },
            layout: [
              { type: "markdown", text: "Invoice {{trigger.payload.number}}" },
              { type: "files", files: file },
            ],
          },
        });

      const def = layoutDef("receipts/{{trigger.payload.number}}.jpg");
      const deps = createDeps(def);
      install(deps);
      const run = await reachReview(def, deps);
      const [task] = service.listOpenBySource("workflow", run.id);
      expect(task!.form!.layout).toEqual([
        { type: "markdown", text: "Invoice INV-42" },
        { type: "files", files: [{ id: expect.any(String), name: "INV-42.jpg", mimeType: "image/jpeg", size: 4 }] },
      ]);

      uninstall?.();
      const missing = layoutDef("receipts/other.jpg");
      const missingDeps = createDeps(missing);
      install(missingDeps);
      const failed = await reachReview(missing, missingDeps);
      expect(service.listOpenBySource("workflow", failed.id)).toEqual([]);
      expect(dagRunStore.get(failed.id)!.stepStatuses.review).toBe("failed");
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  test("an answer resumes the run with the answer as the step result", async () => {
    const def = approvalDef();
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);
    const [task] = service.listOpenBySource("workflow", run.id);

    await service.completeTask(task!.id, alice, { outcome: "approve", data: { costCenter: "CC-7" }, comment: "ok" });
    await settle();

    const after = dagRunStore.get(run.id)!;
    expect(after.stepStatuses.review).toBe("completed");
    expect(after.stepResults.review).toMatchObject({
      outcome: "approve",
      data: { costCenter: "CC-7" },
      comment: "ok",
      respondedBy: { username: "alice" },
      taskId: task!.id,
    });
    expect(deps.dispatched).toContain("book");
  });

  test("the signal cannot be delivered outside the HITL service", async () => {
    const def = approvalDef();
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);
    const signal = signalStore.getWaitingForStep(run.id, "review")!;

    expect(deliverSignal(signal.id, { outcome: "approve" }, { via: "route", coordinatorDeps: deps })).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  test("a manager cancelling the task fails the run", async () => {
    const def = approvalDef();
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);
    const [task] = service.listOpenBySource("workflow", run.id);
    const signal = signalStore.getWaitingForStep(run.id, "review")!;

    await service.cancelTask(task!.id, admin, "wrong vendor");

    const after = dagRunStore.get(run.id)!;
    expect(after.status).toBe("failed");
    expect(after.failureReason).toContain("wrong vendor");
    expect(signalStore.getById(signal.id)!.status).toBe("cancelled");
  });

  test("unknown assignees fail the run without leaving a deliverable signal", async () => {
    const def = approvalDef({ assignees: { users: ["nobody"] } });
    const deps = createDeps(def);
    install(deps);

    const run = await reachReview(def, deps);

    const after = dagRunStore.get(run.id)!;
    expect(after.status).toBe("failed");
    expect(after.failureReason).toContain("nobody");
    expect(signalStore.listWaitingForRun(run.id)).toEqual([]);
    expect(service.listOpenBySource("workflow", run.id)).toEqual([]);
  });

  test("unresolvable templates fail the run before anything is created", async () => {
    const def = approvalDef({ title: "Approve {{trigger.payload.missing}}" });
    const deps = createDeps(def);
    install(deps);

    const run = await reachReview(def, deps);

    expect(dagRunStore.get(run.id)!.failureReason).toContain("could not be prepared");
    expect(signalStore.listWaitingForRun(run.id)).toEqual([]);
  });

  test("without the HITL service the run fails", async () => {
    const def = approvalDef();
    const deps = { ...createDeps(def), hitl: undefined };

    const run = await reachReview(def, deps);

    expect(dagRunStore.get(run.id)!.failureReason).toContain("not available");
  });

  test("onTimeout expire resumes the run with outcome expired", async () => {
    const def = approvalDef({ timeout: 60_000, onTimeout: "expire" });
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);
    const [task] = service.listOpenBySource("workflow", run.id);
    const signal = signalStore.getWaitingForStep(run.id, "review")!;

    signalTimers.arm(signal, 0, signalTimeoutDeps(deps));
    await settle();

    expect(service.getRecord(task!.id)!.status).toBe("expired");
    const after = dagRunStore.get(run.id)!;
    expect(after.stepResults.review).toMatchObject({ outcome: "expired", respondedBy: null, taskId: task!.id });
    expect(deps.dispatched).toContain("book");
  });

  test("a timeout without onTimeout expires the task and fails the run", async () => {
    const def = approvalDef({ timeout: 60_000 });
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);
    const [task] = service.listOpenBySource("workflow", run.id);
    const signal = signalStore.getWaitingForStep(run.id, "review")!;

    signalTimers.arm(signal, 0, signalTimeoutDeps(deps));
    await settle();

    expect(service.getRecord(task!.id)!.status).toBe("expired");
    expect(dagRunStore.get(run.id)!.status).toBe("failed");
  });

  test("the task is due when the timeout elapses", async () => {
    const def = approvalDef({ timeout: 60_000 });
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);

    const [task] = service.listOpenBySource("workflow", run.id);
    const signal = signalStore.getWaitingForStep(run.id, "review")!;
    expect(task!.dueAt).toBe(signal.createdAt + 60_000);
  });

  test("cancelRunTasks cancels the open tasks of a run", async () => {
    const def = approvalDef();
    const deps = createDeps(def);
    install(deps);
    const run = await reachReview(def, deps);

    expect(cancelRunTasks(hitlApi(), run.id, "Workflow run deleted")).toBe(1);
    expect(service.listOpenBySource("workflow", run.id)).toEqual([]);
    expect(cancelRunTasks(undefined, run.id, "x")).toBe(0);
  });

  test("a humanTask root runs next to dispatched roots", async () => {
    const def: DagWorkflowDefinition = {
      name: "parallel-review",
      trigger: { type: "manual" },
      steps: {
        work: { type: "agent", prompt: "work" },
        review: { type: "humanTask", title: "Check", assignees: { users: ["alice"] } } as DagHumanTaskStep,
      },
      edges: [],
    };
    const deps = createDeps(def);
    install(deps);

    const { workflowRunId } = await startRun(def, null, deps);

    expect(deps.dispatched).toEqual(["work"]);
    expect(service.listOpenBySource("workflow", workflowRunId)).toHaveLength(1);
    expect(dagRunStore.get(workflowRunId)!.stepStatuses).toEqual({ work: "running", review: "waiting-signal" });
  });
});

describe("humanTaskOutputSchema", () => {
  test("enumerates outcomes, adds expired, and uses the form as data", () => {
    const schema = humanTaskOutputSchema({
      type: "humanTask",
      title: "t",
      assignees: { users: ["alice"] },
      outcomes: [
        { id: "ok", label: "OK" },
        { id: "no", label: "No" },
      ],
      timeout: 60_000,
      onTimeout: "expire",
      form: { type: "object", properties: { n: { type: "number" } } },
    }) as { properties: Record<string, any> };

    expect(schema.properties.outcome.enum).toEqual(["ok", "no", "expired"]);
    expect(schema.properties.data).toEqual({ type: "object", properties: { n: { type: "number" } } });
    expect(schema.properties.respondedBy.properties.username).toEqual({ type: "string" });
  });

  test("defaults to approve and reject", () => {
    const schema = humanTaskOutputSchema({ type: "humanTask", title: "t", assignees: { roles: ["r"] } }) as {
      properties: Record<string, any>;
    };
    expect(schema.properties.outcome.enum).toEqual(["approve", "reject"]);
  });
});
