/**
 * Tests for the `portal-message` step and its editor warnings.
 */

import { describe, expect, test } from "bun:test";
import type { StepExecutionContext } from "@ext/types";
import type { PortalMessageInput } from "@src/portal/types";
import { createPortalMessageHandler, getPortalMessageWarnings } from "./portalMessage";
import type { DagWorkflowDefinition } from "./schemas";

/** Runs the step; templates resolve to upper case, `{{bad}}` does not resolve. */
async function run(stepDef: Record<string, unknown>, options: { fromPortal?: boolean; runId?: string } = {}) {
  const sent: { runId: string; message: PortalMessageInput }[] = [];
  const logs: string[] = [];
  const handler = createPortalMessageHandler({
    sendMessage: async (runId, message) => {
      if (options.fromPortal === false) return false;
      sent.push({ runId, message });
      return true;
    },
  });
  const result = await handler.execute({ type: "portal-message", slug: "tell", ...stepDef }, {
    workflowRunId: "run-1",
    resolveTemplate: async (text: string) => ({
      resolved: text.toUpperCase(),
      warnings: text.includes("{{bad}}") ? ["bad is not defined"] : [],
    }),
    jobLog: async (line: string) => void logs.push(line),
  } as unknown as StepExecutionContext);
  return { result, sent, logs };
}

describe("portal-message step", () => {
  test("sends the resolved text and files", async () => {
    const { result, sent } = await run({ message: "done", files: ["a.pdf"] });
    expect(result).toEqual({ sent: true });
    expect(sent).toEqual([{ runId: "run-1", message: { body: "DONE", files: ["A.PDF"] } }]);
  });

  test("completes and logs it when the run was not started from the portal", async () => {
    const { result, logs } = await run({ message: "done" }, { fromPortal: false });
    expect(result).toEqual({ sent: false });
    expect(logs.join()).toContain("not started from the portal");
  });

  test("fails instead of sending a text with gaps, a secret, or a malformed configuration", async () => {
    await expect(run({ message: "Hello {{bad}}" })).rejects.toThrow("Unresolved template expressions in message");
    await expect(run({ message: "{{secret.KEY}}" })).rejects.toThrow('must not use "secret"');
    await expect(run({ message: "x", files: ["{{env.HOME}}"] })).rejects.toThrow('must not use "env"');
    await expect(run({ message: 5 })).rejects.toThrow("Invalid portal-message step configuration");
  });
});

describe("getPortalMessageWarnings", () => {
  const wf = (step: Record<string, unknown>, trigger = "portal") =>
    ({
      name: "w",
      trigger: { type: trigger },
      steps: { tell: { type: "portal-message", ...step } },
      edges: [],
    }) as unknown as DagWorkflowDefinition;

  test("accepts a message in a portal workflow", () => {
    expect(getPortalMessageWarnings(wf({ message: "hi" }))).toEqual([]);
    expect(getPortalMessageWarnings(wf({ files: ["a.pdf"] }))).toEqual([]);
  });

  test("reports an empty message, a secret, and a workflow nobody starts in the portal", () => {
    expect(getPortalMessageWarnings(wf({ message: " " }))[0]?.message).toContain("empty");
    expect(getPortalMessageWarnings(wf({ message: "{{secret.KEY}}" }))[0]).toMatchObject({ field: "message" });
    expect(getPortalMessageWarnings(wf({ message: "hi" }, "manual"))[0]?.message).toContain("Nobody gets this message");
  });
});
