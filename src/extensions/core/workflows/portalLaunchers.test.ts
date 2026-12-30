/**
 * Tests for the portal launcher provider of the workflows extension.
 */

import { describe, expect, test } from "bun:test";
import { createPortalLauncherProvider, toPortalLauncher } from "./portalLaunchers";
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
    expect(toPortalLauncher(wf("receipts", { type: "portal" }, { description: "Scan a receipt" }))).toEqual({
      name: "receipts",
      title: "receipts",
      description: "Scan a receipt",
      form: { version: 1, schema: { type: "object", properties: {} } },
      roles: [],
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
      toPortalLauncher(wf("receipts", { type: "portal", portal: { title: "Receipt", form, roles: ["acc"] } })),
    ).toEqual({
      name: "receipts",
      title: "Receipt",
      description: null,
      form,
      roles: ["acc"],
    });
  });

  test("skips other trigger types", () => {
    expect(toPortalLauncher(wf("m", { type: "manual" }))).toBeNull();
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

  test("lists the portal workflows that may start on their own", () => {
    const provider = createPortalLauncherProvider(selection, async () => ({ workflowRunId: "r" }));
    expect(provider.list().map((l) => l.name)).toEqual(["receipts"]);
  });

  test("starts a portal workflow with the given run id and refuses others", async () => {
    const calls: [string, unknown, string][] = [];
    const provider = createPortalLauncherProvider(selection, async (def, payload, runId) => {
      calls.push([def.name, payload, runId]);
    });
    await provider.start("receipts", { x: 1 }, "run-9");
    expect(calls).toEqual([["receipts", { x: 1 }, "run-9"]]);
    await expect(provider.start("manual", {}, "r")).rejects.toThrow();
    await expect(provider.start("off", {}, "r")).rejects.toThrow();
    await expect(provider.start("missing", {}, "r")).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });
});
