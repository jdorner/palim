/** Tests for which version of a workflow each kind of start uses. */

import { beforeEach, describe, expect, test } from "bun:test";
import type { WorkflowLoadError } from "@shared/workflows";
import { createWorkflowTestDb } from "@src/test/db";
import { approveDefinition, setAutoStart } from "./approvalStore";
import type { DagWorkflowDefinition } from "./schemas";
import { createStartSelection, type StartSelection } from "./startSelection";

/** A workflow whose only step runs `command`. */
const workflow = (command: string) =>
  ({
    name: "report",
    trigger: { type: "schedule", ref: "daily" },
    steps: { a: { type: "test", command } },
    edges: [],
  }) as unknown as DagWorkflowDefinition;

const approved = workflow("approved");
const changed = workflow("changed by the agent");

let store: Map<string, DagWorkflowDefinition>;
let loadError: WorkflowLoadError | undefined;
let selection: StartSelection;

beforeEach(() => {
  createWorkflowTestDb();
  store = new Map([["report", approved]]);
  loadError = undefined;
  selection = createStartSelection(store, () => loadError);
});

describe("automatic starts", () => {
  test("keep using the approved version after the file changed", () => {
    approveDefinition(approved, { userId: "u1", origin: "file", autoStart: true });
    store.set("report", changed);
    expect(selection.autoStartable()).toEqual([approved]);
    expect(selection.forAutoStart("report")).toEqual(approved);
    expect(selection.forDispatch("report")).toEqual(approved);
  });

  test("need an approval and the switch", () => {
    expect(selection.autoStartable()).toEqual([]);
    expect(selection.blockerOf("report")).toBe("not_approved");
    expect(() => selection.forDispatch("report")).toThrow("not approved");

    approveDefinition(approved, { userId: "u1", origin: "file" });
    expect(selection.autoStartable()).toEqual([]);
    expect(selection.blockerOf("report")).toBe("auto_start_off");
    expect(() => selection.forDispatch("report")).toThrow("Automatic starts are off");

    setAutoStart("report", true);
    expect(selection.blockerOf("report")).toBeUndefined();
    expect(selection.autoStartable()).toHaveLength(1);
  });

  test("an invalid file keeps the approved version running, a missing one starts nothing", () => {
    approveDefinition(approved, { userId: "u1", origin: "file", autoStart: true });
    store.delete("report");
    loadError = { file: "report.json5", name: "report", error: "broken" } as unknown as WorkflowLoadError;
    expect(selection.autoStartable()).toEqual([approved]);

    loadError = undefined;
    expect(selection.autoStartable()).toEqual([]);
    expect(() => selection.forDispatch("report")).toThrow("report");
    expect(selection.forManualStart("report", false, true)).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("starts by hand", () => {
  test("run the approved version, or the file as a test run", () => {
    expect(selection.forManualStart("report", false, true)).toEqual({ ok: false, reason: "not_approved" });
    expect(selection.forManualStart("report", true, true)).toEqual({ ok: true, definition: approved, testRun: true });

    approveDefinition(approved, { userId: "u1", origin: "file" });
    expect(selection.forManualStart("report", true, true)).toEqual({ ok: true, definition: approved, testRun: false });

    store.set("report", changed);
    expect(selection.forManualStart("report", false, true)).toEqual({ ok: true, definition: approved, testRun: false });
    expect(selection.forManualStart("report", true, true)).toEqual({ ok: true, definition: changed, testRun: true });
  });

  test("run what nobody approved only for who may approve", () => {
    expect(selection.forManualStart("report", true, false)).toEqual({ ok: false, reason: "not_approved" });

    approveDefinition(approved, { userId: "u1", origin: "file" });
    expect(selection.forManualStart("report", true, false)).toEqual({ ok: true, definition: approved, testRun: false });

    store.set("report", changed);
    expect(selection.forManualStart("report", true, false)).toEqual({
      ok: true,
      definition: approved,
      testRun: false,
      insteadOfFile: true,
    });
  });

  test("report an unknown workflow", () => {
    expect(selection.forManualStart("other", true, true)).toEqual({ ok: false, reason: "not_found" });
    expect(selection.forManualStart("other", false, true)).toEqual({ ok: false, reason: "not_found" });
  });
});
