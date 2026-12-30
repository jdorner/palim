/**
 * Tests for what people decided about workflows: approving a version, the
 * switch for automatic starts, and the one-time adoption of existing workflows.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { createWorkflowTestDb } from "@src/test/db";
import {
  adoptExistingWorkflows,
  approveDefinition,
  describeApproval,
  forgetWorkflow,
  getBinding,
  isAutoStartable,
  listBindings,
  setAutoStart,
} from "./approvalStore";
import type { DagWorkflowDefinition } from "./schemas";
import { getVersionInfo, listVersions } from "./versionStore";

/** A workflow whose only step runs `command`. */
function workflow(command = "one", extra: Partial<DagWorkflowDefinition> = {}): DagWorkflowDefinition {
  return {
    name: "report",
    trigger: { type: "manual" },
    steps: { a: { type: "test", command } },
    edges: [],
    ...extra,
  } as unknown as DagWorkflowDefinition;
}

beforeEach(() => {
  createWorkflowTestDb();
});

describe("approveDefinition", () => {
  test("a workflow nobody decided about has no approval and does not start on its own", () => {
    expect(getBinding("report")).toEqual({
      workflowName: "report",
      approvedVersionId: null,
      autoStart: false,
      renamedFrom: null,
    });
    expect(isAutoStartable(getBinding("report"))).toBe(false);
    expect(describeApproval(workflow())).toMatchObject({ state: "none", version: null });
  });

  test("approves without touching the switch unless asked", () => {
    expect(approveDefinition(workflow(), { userId: "u1", origin: "file" })).toBe(1);
    expect(isAutoStartable(getBinding("report"))).toBe(false);

    expect(approveDefinition(workflow("two"), { userId: "u1", origin: "file", autoStart: true })).toBe(2);
    expect(isAutoStartable(getBinding("report"))).toBe(true);

    approveDefinition(workflow("three"), { userId: "u1", origin: "editor" });
    expect(getBinding("report").autoStart).toBe(true);
  });

  test("a changed file is pending, a new description is not", () => {
    approveDefinition(workflow(), { userId: "u1", origin: "file" });
    expect(describeApproval(workflow())).toMatchObject({ state: "approved", version: 1 });
    expect(describeApproval(workflow("two"))).toMatchObject({ state: "pending", version: 1 });
    expect(describeApproval(workflow("one", { description: "New", group: "g" })).state).toBe("approved");
  });

  test("automatic starts need an approved version even when switched on", () => {
    setAutoStart("report", true);
    expect(isAutoStartable(getBinding("report"))).toBe(false);
  });
});

test("a workflow created again after a deletion inherits nothing", () => {
  approveDefinition(workflow(), { userId: "u1", origin: "file", autoStart: true });
  forgetWorkflow("report");
  expect(getBinding("report")).toEqual({
    workflowName: "report",
    approvedVersionId: null,
    autoStart: false,
    renamedFrom: null,
  });
  expect(describeApproval(workflow()).state).toBe("none");
  expect(listVersions("report")).toEqual([]);
});

describe("adoptExistingWorkflows", () => {
  test("takes over what started on its own, recorded as a migration", () => {
    const adopted = adoptExistingWorkflows([
      workflow(),
      workflow("x", { name: "draft-one", draft: true }),
      workflow("x", { name: "off", enabled: false }),
    ]);
    expect(adopted).toBe(1);
    expect(listBindings().map((b) => b.workflowName)).toEqual(["report"]);
    expect(isAutoStartable(getBinding("report"))).toBe(true);
    expect(describeApproval(workflow())).toMatchObject({ state: "approved" });
    expect(getVersionInfo(getBinding("report").approvedVersionId ?? "")?.origin).toBe("migration");
  });

  test("runs once: a later start approves nothing the agent wrote since", () => {
    expect(adoptExistingWorkflows([])).toBe(0);
    expect(adoptExistingWorkflows([workflow()])).toBeNull();
    expect(getBinding("report").approvedVersionId).toBeNull();
  });
});
