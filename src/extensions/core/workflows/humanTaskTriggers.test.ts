/**
 * Tests for the trigger types `human-task` and `human-task-due`.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import type { HitlTaskRecord, Logger, TriggerTypeDefinition } from "@ext/types";
import { Value } from "@sinclair/typebox/value";
import { createWorkflowTestDb } from "@src/test/db";
import * as dagRunStore from "./dagRunStore";
import { HumanTaskPayloadSchema, installHumanTaskTriggers } from "./humanTaskTriggers";
import { childDispatchDepth } from "./runLineage";
import type { DagWorkflowDefinition } from "./schemas";

type Listener = Parameters<Parameters<typeof installHumanTaskTriggers>[0]["hitl"]["subscribe"]>[0];

/** A task the `review` step of run `run-1` created. */
function task(overrides: Partial<HitlTaskRecord> = {}): HitlTaskRecord {
  return {
    id: "task-1",
    source: { kind: "workflow", id: "run-1", ref: { workflow: "invoices", stepSlug: "review" } },
    title: "Approve invoice 42",
    priority: "high",
    createdAt: 0,
    dueAt: 60_000,
    createdBy: "u-admin",
    assignees: { users: ["u-alice", "u-gone"], roles: ["accounting"] },
    ...overrides,
  } as HitlTaskRecord;
}

/** Installs the triggers for a workflow `invoices` with the given trigger type. */
function setup(triggerType = "manual", portalUrl = "https://example.com/portal") {
  const registered = new Map<string, TriggerTypeDefinition>();
  const fired: { type: string; payload: unknown; options: unknown; depth: number }[] = [];
  let listener: Listener = () => {};
  const uninstall = installHumanTaskTriggers({
    triggerTypes: {
      register: (type, definition) => void registered.set(type, definition),
      fire: async (type, payload, options) => {
        fired.push({ type, payload, options, depth: childDispatchDepth("notify") });
        return [];
      },
    },
    hitl: {
      subscribe: (l) => {
        listener = l;
        return () => {
          listener = () => {};
        };
      },
      describeUser: (id) => (id === "u-alice" ? { id, username: "alice", displayName: null } : null),
    },
    getWorkflowDefinition: () => ({ trigger: { type: triggerType } }) as DagWorkflowDefinition,
    portalUrl,
    log: { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger,
  });
  return { registered, fired, uninstall, emit: (change: Parameters<Listener>[0]) => listener(change) };
}

beforeEach(() => {
  createWorkflowTestDb();
});

describe("human task triggers", () => {
  test("fire for new and due tasks with the task as payload, not for other changes", () => {
    const { registered, fired, emit } = setup();
    expect([...registered.keys()]).toEqual(["human-task", "human-task-due"]);

    emit({ type: "created", task: task() });
    emit({ type: "updated", task: task() });
    emit({ type: "due", task: task() });

    expect(fired.map((f) => f.type)).toEqual(["human-task", "human-task-due"]);
    expect(fired[0]).toMatchObject({
      payload: {
        taskId: "task-1",
        title: "Approve invoice 42",
        priority: "high",
        createdAt: "1970-01-01T00:00:00.000Z",
        dueAt: "1970-01-01T00:01:00.000Z",
        assignees: { users: ["alice"], roles: ["accounting"] },
        workflow: { workflowRunId: "run-1", workflowName: "invoices", stepSlug: "review" },
        url: "https://example.com/portal/#/tasks/task-1",
      },
      options: { initiatorUserId: "u-admin" },
    });
    expect(Value.Check(HumanTaskPayloadSchema, fired[0]!.payload)).toBe(true);
  });

  test("document the payload and the loop rule for both types", () => {
    for (const { docs } of setup().registered.values()) {
      expect(docs).toContain("cannot start itself in a loop");
      expect(docs).toContain("Payload (`trigger.payload`)");
      expect(docs).not.toContain("SHARED_DOCS");
    }
  });

  test("have an empty url without a portal address, and no workflow for other sources", () => {
    const { fired, emit } = setup("manual", "");
    emit({ type: "created", task: task({ dueAt: null, source: { kind: "other", id: "x", ref: {} } }) });
    expect(fired[0]!.payload).toMatchObject({ url: "", dueAt: null, workflow: null });
    expect(Value.Check(HumanTaskPayloadSchema, fired[0]!.payload)).toBe(true);
  });

  test("do not fire for tasks of workflows that start on tasks", () => {
    for (const type of ["human-task", "human-task-due"]) {
      const { fired, emit } = setup(type);
      emit({ type: "created", task: task() });
      emit({ type: "due", task: task() });
      expect(fired).toEqual([]);
    }
  });

  test("count the started runs as children of the run that created the task", () => {
    dagRunStore.create({
      id: "run-1",
      workflowName: "invoices",
      status: "running",
      edgeStates: {},
      stepStatuses: {},
      stepResults: {},
      triggerPayload: null,
      failureReason: null,
      dispatchDepth: 4,
    });
    const { fired, emit } = setup();
    emit({ type: "created", task: task() });
    expect(fired[0]!.depth).toBe(5);
  });

  test("stop firing once uninstalled", () => {
    const { fired, emit, uninstall } = setup();
    uninstall();
    emit({ type: "created", task: task() });
    expect(fired).toEqual([]);
  });
});
