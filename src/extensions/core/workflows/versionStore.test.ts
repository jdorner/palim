/**
 * Tests for the version store: which definitions count as the same version,
 * and that versions live as long as a run uses them.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import { createWorkflowTestDb } from "@src/test/db";
import * as dagRunStore from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import {
  definitionOfRun,
  deleteUnusedVersions,
  ensureVersion,
  getVersionDefinition,
  versionNumberOfRun,
} from "./versionStore";

const base: DagWorkflowDefinition = {
  name: "daily",
  trigger: { type: "manual" },
  steps: { a: { type: "agent", prompt: "one" } },
  edges: [],
};

beforeEach(() => {
  createWorkflowTestDb();
});

/** Creates a run of a version. */
function createRun(versionId: string | null): string {
  const id = crypto.randomUUID();
  dagRunStore.create({
    id,
    workflowName: "daily",
    status: "completed",
    edgeStates: {},
    stepStatuses: {},
    stepResults: {},
    triggerPayload: null,
    failureReason: null,
    versionId,
  });
  return id;
}

describe("ensureVersion", () => {
  test("stores the same definition once", () => {
    const { id } = ensureVersion(base);
    expect(ensureVersion(structuredClone(base)).id).toBe(id);
    expect(getVersionDefinition(id)).toEqual(base);
  });

  test("ignores what does not change a run", () => {
    const { id } = ensureVersion(base);
    expect(ensureVersion({ ...base, description: "Text", group: "Ops", draft: true, enabled: false }).id).toBe(id);
  });

  test("a changed step or another workflow name is another version", () => {
    const { id } = ensureVersion(base);
    expect(ensureVersion({ ...base, steps: { a: { type: "agent", prompt: "two" } } }).id).not.toBe(id);
    expect(ensureVersion({ ...base, name: "weekly" }).id).not.toBe(id);
    expect(getVersionDefinition(id)).toEqual(base);
  });
});

describe("version numbers", () => {
  const changed = (prompt: string) => ({ ...base, steps: { a: { type: "agent" as const, prompt } } });

  test("count per workflow, and an earlier definition gets its number back", () => {
    expect(ensureVersion(base).number).toBe(1);
    expect(ensureVersion(changed("two")).number).toBe(2);
    expect(ensureVersion(base).number).toBe(1);
    expect(ensureVersion({ ...base, name: "weekly" }).number).toBe(1);
  });

  test("a number is not given out again after its runs are deleted", () => {
    const first = createRun(ensureVersion(base).id);
    const second = createRun(ensureVersion(changed("two")).id);

    deleteUnusedVersions(dagRunStore.deleteByIds([first, second]));

    expect(ensureVersion(changed("three")).number).toBe(3);
  });

  test("a run knows its number, an older run has none", () => {
    expect(versionNumberOfRun({ versionId: ensureVersion(base).id })).toBe(1);
    expect(versionNumberOfRun({ versionId: null })).toBeNull();
  });
});

describe("definitionOfRun", () => {
  const current = () => ({ ...base, description: "current" });

  test("returns the run's version, not the current definition", () => {
    expect(definitionOfRun({ workflowName: "daily", versionId: ensureVersion(base).id }, current)).toEqual(base);
  });

  test("a run from before versions were stored follows the current definition", () => {
    expect(definitionOfRun({ workflowName: "daily", versionId: null }, current)?.description).toBe("current");
  });

  test("a missing version is not replaced by the current definition", () => {
    expect(definitionOfRun({ workflowName: "daily", versionId: "gone" }, current)).toBeUndefined();
  });
});

describe("deleteUnusedVersions", () => {
  test("keeps an older version until its last run is deleted", () => {
    const { id: versionId } = ensureVersion(base);
    const [first, second] = [createRun(versionId), createRun(versionId)];
    ensureVersion({
      ...base,
      trigger: { type: "manual" },
      edges: [],
      steps: { b: { type: "agent", prompt: "newer" } },
    });

    deleteUnusedVersions(dagRunStore.deleteByIds([first]));
    expect(getVersionDefinition(versionId)).toEqual(base);

    deleteUnusedVersions(dagRunStore.deleteByIds([second]));
    expect(getVersionDefinition(versionId)).toBeUndefined();
  });
});
