import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PresentEntry } from "@shared/present";
import { buildPresentCommand } from "@src/present";
import type { CommandContext } from "just-bash";
import type { DagWorkflowRun } from "./dagRunStore";
import { registerWorkflowPresentTypes, runIdOfRef, summarizeRun, summarizeWorkflow } from "./presentTypes";
import type { DagWorkflowDefinition } from "./schemas";

const ctx = {} as CommandContext;

const daily: DagWorkflowDefinition = {
  name: "daily-report",
  description: "Mails the report",
  draft: true,
  trigger: { type: "schedule", ref: "mornings" },
  steps: { fetch: { type: "agent", prompt: "x" }, send: { type: "agent", prompt: "y" } },
  edges: [{ from: "fetch", to: "send" }],
} as DagWorkflowDefinition;

const run = {
  id: "0123456789abcdef",
  workflowName: "daily-report",
  status: "failed",
  failureReason: "Step send failed:\n  SMTP refused",
} as DagWorkflowRun;

let unregister: () => void;

beforeEach(() => {
  unregister = registerWorkflowPresentTypes({
    getWorkflow: (name) => (name === daily.name ? daily : undefined),
    loadErrorFor: (name) => (name === "broken" ? { file: "broken.json5", error: "bad edge", name } : undefined),
    getRun: (id) => (id === run.id ? run : null),
  });
});

afterEach(() => unregister());

describe("workflow card type", () => {
  test("summarizes state, trigger, steps and description", () => {
    expect(summarizeWorkflow(daily)).toBe(
      'Workflow daily-report (draft, schedule trigger "mornings", 2 steps): Mails the report',
    );
    expect(summarizeWorkflow({ ...daily, draft: undefined, description: " ", trigger: { type: "manual" } })).toBe(
      "Workflow daily-report (manual trigger, 2 steps)",
    );
  });

  test("present records a loaded workflow and refuses a missing or broken one", async () => {
    const buffer: PresentEntry[] = [];
    const present = buildPresentCommand(buffer);
    expect((await present(["workflow", "daily-report"], ctx)).exitCode).toBe(0);
    expect(buffer[0]).toMatchObject({ type: "workflow", ref: "daily-report" });

    const missing = await present(["workflow", "nope"], ctx);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("Workflow not found: nope");
    const broken = await present(["workflow", "broken"], ctx);
    expect(broken.stderr).toContain("broken.json5 is invalid: bad edge");
    expect(buffer).toHaveLength(1);
  });
});

describe("run card type", () => {
  test("summarizes a failed run with its reason on one line", () => {
    expect(summarizeRun(run)).toBe("Run 01234567 of workflow daily-report: failed (Step send failed: SMTP refused)");
    expect(summarizeRun({ ...run, status: "completed", failureReason: null })).toBe(
      "Run 01234567 of workflow daily-report: completed",
    );
  });

  test("stores the ref as <workflow>/<runId>, from either form", async () => {
    const buffer: PresentEntry[] = [];
    const present = buildPresentCommand(buffer);
    expect((await present(["run", run.id], ctx)).exitCode).toBe(0);
    expect((await present(["run", `daily-report/${run.id}`], ctx)).exitCode).toBe(0);
    expect(buffer.map((e) => e.ref)).toEqual([`daily-report/${run.id}`, `daily-report/${run.id}`]);
    expect(runIdOfRef(buffer[0]!.ref)).toBe(run.id);
  });

  test("refuses an unknown run", async () => {
    const result = await buildPresentCommand([])(["run", "nope"], ctx);
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "present: Workflow run not found: nope\n" });
  });
});
