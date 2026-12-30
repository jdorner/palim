/**
 * Tests for renamed workflows: when a rename is recognized, and what approving
 * the new name takes over. Drives the tracker through the file index, as the
 * extension does.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import type { Logger } from "@ext/types";
import { createWorkflowTestDb } from "@src/test/db";
import { approveDefinition, describeApproval, getBinding } from "./approvalStore";
import * as dagRunStore from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import { definitionHash, ensureVersion, findVersion, listVersions, versionNumberOfRun } from "./versionStore";
import { createWorkflowFileIndex } from "./workflowFileIndex";
import { createRenameTracker } from "./workflowRenames";

const def = (name: string, prompt = "one"): DagWorkflowDefinition => ({
  name,
  trigger: { type: "manual" },
  steps: { a: { type: "agent", prompt } },
  edges: [],
});

let store: Map<string, DagWorkflowDefinition>;
let write: (file: string, definition: DagWorkflowDefinition | null, error?: string) => void;
/** Starts over with the given files, as a restart does. */
let restart: (files: Record<string, DagWorkflowDefinition>) => void;

beforeEach(() => {
  createWorkflowTestDb();
  const log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
  restart = (files) => {
    store = new Map();
    const index = createWorkflowFileIndex(store, log, (previous, name) => tracker.fileRenamed(previous, name));
    const tracker = createRenameTracker(store, (name) => index.loadErrorFor(name) !== undefined, log);
    index.replaceAll(Object.entries(files).map(([file, definition]) => ({ file, definition })));
    tracker.filesChanged();
    write = (file, definition, error) => {
      index.applyFile(file, definition, error === undefined ? undefined : { file, error });
      tracker.filesChanged();
    };
  };
  restart({ "old.json5": def("old") });
});

const approve = (definition: DagWorkflowDefinition, autoStart?: boolean) =>
  approveDefinition(definition, { userId: "u1", origin: "file", autoStart });
const renamedFrom = (name: string) => getBinding(name).renamedFrom;

function createRun(id: string, workflowName: string, versionId: string): void {
  dagRunStore.create({
    id,
    workflowName,
    status: "completed",
    edgeStates: {},
    stepStatuses: {},
    stepResults: {},
    triggerPayload: null,
    failureReason: null,
    versionId,
  });
}

describe("recognizing a rename", () => {
  beforeEach(() => {
    approve(def("old"), true);
  });

  test("another name in the same file, even with other changes", () => {
    write("old.json5", def("new", "changed"));
    expect(renamedFrom("new")).toBe("old");
    expect(describeApproval(def("new", "changed"))).toMatchObject({
      state: "none",
      renamedFrom: { name: "old", version: 1, autoStart: true },
    });
  });

  test("a new file with the same content, once the old one is gone", () => {
    write("new.json5", def("new"));
    expect(renamedFrom("new")).toBeNull();
    write("old.json5", null);
    expect(renamedFrom("new")).toBe("old");
  });

  test("a change nobody approved is recognized in a new file, too", () => {
    write("old.json5", def("old", "pending"));
    write("new.json5", def("new", "pending"));
    write("old.json5", null);
    expect(renamedFrom("new")).toBe("old");
  });

  test("while Palim was not running", () => {
    restart({ "new.json5": def("new") });
    expect(renamedFrom("new")).toBe("old");
  });

  test("renamed twice, the history is still found", () => {
    write("old.json5", def("new"));
    write("old.json5", def("newer"));
    expect(renamedFrom("newer")).toBe("old");
    expect(renamedFrom("new")).toBeNull();
  });

  test("renamed back, everything is as before", () => {
    write("old.json5", def("new"));
    write("old.json5", def("old"));
    expect(renamedFrom("new")).toBeNull();
    expect(describeApproval(def("old"))).toMatchObject({ state: "approved", renamedFrom: null });
  });

  test("not when the content differs, the old file is only broken, or the name has an approval of its own", () => {
    write("new.json5", def("new", "something else"));
    write("old.json5", null, "broken");
    write("copy.json5", def("copy"));
    expect(renamedFrom("copy")).toBeNull();
    write("old.json5", null);
    expect(renamedFrom("new")).toBeNull();

    restart({ "old.json5": def("old"), "own.json5": def("own") });
    approve(def("own"));
    write("own.json5", null);
    write("old.json5", def("own"));
    expect(renamedFrom("own")).toBeNull();
  });
});

describe("approving a renamed workflow", () => {
  test("takes over versions, runs and automatic starts under the new name", () => {
    approve(def("old"), true);
    approve(def("old", "two"));
    createRun("r1", "old", findVersion("old", 1)!.id);
    write("old.json5", def("new", "two"));

    expect(approve(def("new", "two"))).toBe(2);

    expect(getBinding("new")).toMatchObject({ autoStart: true, renamedFrom: null });
    expect(describeApproval(def("new", "two"))).toMatchObject({ state: "approved", version: 2 });
    expect(listVersions("new").map((v) => v.number)).toEqual([2, 1]);
    expect(findVersion("new", 1)?.definition).toEqual(def("new"));
    expect(dagRunStore.get("r1")?.workflowName).toBe("new");
    expect(listVersions("old")).toEqual([]);
    expect(getBinding("old").approvedVersionId).toBeNull();
  });

  test("keeps test runs of the new name: same content is merged, other content counted on", () => {
    approve(def("old"), true);
    write("old.json5", def("new"));
    createRun("same", "new", ensureVersion(def("new")).id);
    createRun("other", "new", ensureVersion(def("new", "tried")).id);

    expect(approve(def("new"))).toBe(1);

    const version = (id: string) => versionNumberOfRun(dagRunStore.get(id)!);
    expect(version("same")).toBe(1);
    expect(version("other")).toBe(3);
    expect(findVersion("new", 1)?.definition && definitionHash(findVersion("new", 1)!.definition)).toBe(
      definitionHash(def("new")),
    );
  });

  test("the switch can be decided with the approval", () => {
    approve(def("old"), true);
    write("old.json5", def("new"));
    approve(def("new"), false);
    expect(getBinding("new").autoStart).toBe(false);
  });
});
