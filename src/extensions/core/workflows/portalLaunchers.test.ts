/**
 * Tests for the portal launcher provider of the workflows extension.
 */

import { describe, expect, test } from "bun:test";
import { countPortalWorkflowsRunAs, createPortalLauncherProvider, toPortalLauncher } from "./portalLaunchers";
import type { DagWorkflowDefinition } from "./schemas";

/** Builds a minimal workflow with the given trigger. */
function wf(
  name: string,
  trigger: DagWorkflowDefinition["trigger"],
  extra: Partial<DagWorkflowDefinition> = {},
): DagWorkflowDefinition {
  return { name, trigger, steps: { a: { type: "noop" } as never }, edges: [], ...extra };
}

describe("toPortalLauncher", () => {
  test("applies defaults", () => {
    expect(toPortalLauncher(wf("receipts", { type: "portal" }, { description: "Scan a receipt" }), "u1")).toEqual({
      name: "receipts",
      title: "receipts",
      description: "Scan a receipt",
      form: { version: 1, schema: { type: "object", properties: {} } },
      roles: [],
      runAsUserId: "u1",
    });
  });

  test("uses the portal configuration", () => {
    const form = {
      version: 1 as const,
      schema: {
        type: "object",
        properties: { receipts: { type: "array", items: { type: "object", format: "file" } } },
      },
    };
    expect(
      toPortalLauncher(wf("receipts", { type: "portal", portal: { title: "Receipt", form, roles: ["acc"] } }), null),
    ).toEqual({
      name: "receipts",
      title: "Receipt",
      description: null,
      form,
      roles: ["acc"],
      runAsUserId: null,
    });
  });

  test("skips other trigger types", () => {
    expect(toPortalLauncher(wf("m", { type: "manual" }), "u1")).toBeNull();
  });
});

describe("createPortalLauncherProvider", () => {
  const receipts = wf("receipts", { type: "portal" });
  const manual = wf("manual", { type: "manual" });
  // `off` may not start on its own, so the selection leaves it out.
  const selection = {
    autoStartable: () => [receipts, manual],
    forAutoStart: (name: string) => [receipts, manual].find((d) => d.name === name),
  };
  const store = new Map([receipts, manual, wf("off", { type: "portal" })].map((d) => [d.name, d]));
  const bindings: Record<string, string> = { receipts: "u1", manual: "u1", off: "u1" };
  const runAsOf = (name: string) => bindings[name] ?? null;

  test("lists the portal workflows that may start on their own with their bindings", () => {
    const provider = createPortalLauncherProvider(selection, async () => ({ workflowRunId: "r" }), runAsOf);
    expect(provider.list().map((l) => [l.name, l.runAsUserId])).toEqual([["receipts", "u1"]]);
  });

  test("starts a portal workflow as the given initiator and refuses others", async () => {
    const calls: [string, unknown, string, string][] = [];
    const provider = createPortalLauncherProvider(
      selection,
      async (def, payload, initiator, runId) => {
        calls.push([def.name, payload, initiator, runId]);
      },
      runAsOf,
    );
    await provider.start("receipts", { x: 1 }, "u1", "run-9");
    expect(calls).toEqual([["receipts", { x: 1 }, "u1", "run-9"]]);
    await expect(provider.start("manual", {}, "u1", "r")).rejects.toThrow();
    await expect(provider.start("off", {}, "u1", "r")).rejects.toThrow();
    expect(calls).toHaveLength(1);
    await expect(provider.start("missing", {}, "u1", "r")).rejects.toThrow();
  });

  test("counts the portal workflows bound to the user, also those that may not start", () => {
    expect(countPortalWorkflowsRunAs(store, "u1", runAsOf)).toBe(2);
    expect(countPortalWorkflowsRunAs(store, "u2", runAsOf)).toBe(0);
  });
});
