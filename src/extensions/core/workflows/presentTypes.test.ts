import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PresentEntry } from "@shared/present";
import { buildPresentCommand } from "@src/present";
import type { CommandContext } from "just-bash";
import type { DagWorkflowRun } from "./dagRunStore";
import {
  payloadFields,
  registerWorkflowPresentTypes,
  runFormProblem,
  runIdOfRef,
  summarizeRun,
  summarizeWorkflow,
} from "./presentTypes";
import type { DagWorkflowDefinition } from "./schemas";

const ctx = {} as CommandContext;

const daily: DagWorkflowDefinition = {
  name: "daily-report",
  description: "Mails the report",
  trigger: { type: "schedule", ref: "mornings" },
  steps: { fetch: { type: "agent", prompt: "x" }, send: { type: "agent", prompt: "y" } },
  edges: [{ from: "fetch", to: "send" }],
} as DagWorkflowDefinition;

const invoice: DagWorkflowDefinition = {
  name: "invoice",
  trigger: { type: "manual", outputSchema: { customer: "string", amount: "number" } },
  steps: { book: { type: "agent", prompt: "x" } },
  edges: [],
} as unknown as DagWorkflowDefinition;

const run = {
  id: "0123456789abcdef",
  workflowName: "daily-report",
  status: "failed",
  failureReason: "Step send failed:\n  SMTP refused",
} as DagWorkflowRun;

let unregister: () => void;

beforeEach(() => {
  unregister = registerWorkflowPresentTypes({
    getWorkflow: (name) => [daily, invoice].find((wf) => wf.name === name),
    loadErrorFor: (name) => (name === "broken" ? { file: "broken.json5", error: "bad edge", name } : undefined),
    stateOf: () => ({ approval: "none", autoStart: false }),
    getRun: (id) => (id === run.id ? run : null),
  });
});

afterEach(() => unregister());

describe("workflow card type", () => {
  test("summarizes state, trigger, steps and description", () => {
    expect(summarizeWorkflow(daily, { approval: "none", autoStart: false })).toBe(
      'Workflow daily-report (not approved, schedule trigger "mornings", 2 steps): Mails the report',
    );
    expect(summarizeWorkflow(daily, { approval: "pending", autoStart: false })).toContain(
      "(change not approved, automatic starts off, schedule trigger",
    );
    expect(
      summarizeWorkflow(
        { ...daily, description: " ", trigger: { type: "manual" } },
        { approval: "approved", autoStart: true },
      ),
    ).toBe("Workflow daily-report (manual trigger, 2 steps)");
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

describe("workflow reload before a card", () => {
  test("loads the workflow from disk first, but only for a valid name", async () => {
    unregister();
    const reloaded: string[] = [];
    let loaded = false;
    unregister = registerWorkflowPresentTypes({
      getWorkflow: (name) => (loaded && name === daily.name ? daily : undefined),
      loadErrorFor: () => undefined,
      stateOf: () => ({ approval: "none", autoStart: false }),
      getRun: () => null,
      reloadWorkflow: async (name) => {
        reloaded.push(name);
        loaded = true;
      },
    });
    const buffer: PresentEntry[] = [];
    const present = buildPresentCommand(buffer);
    expect((await present(["workflow", "daily-report"], ctx)).exitCode).toBe(0);
    expect((await present(["run-form", "daily-report"], ctx)).exitCode).toBe(0);
    expect((await present(["workflow", "../secrets"], ctx)).exitCode).toBe(1);
    expect(reloaded).toEqual(["daily-report", "daily-report"]);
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

describe("run-form card type", () => {
  test("reads the trigger's payload fields", () => {
    expect(payloadFields(invoice)).toEqual(["customer", "amount"]);
    expect(payloadFields(daily)).toBeUndefined();
  });

  test("refuses proposed fields the trigger does not declare", () => {
    expect(runFormProblem(invoice, { customer: "ACME", total: 3 })).toBe(
      "unknown payload field total for workflow invoice (fields: customer, amount)",
    );
    expect(runFormProblem(invoice, { customer: "ACME" })).toBeUndefined();
    expect(runFormProblem(daily, { anything: 1 })).toBeUndefined();
  });

  test("present records the proposed payload; the summary names only the fields", async () => {
    const buffer: PresentEntry[] = [];
    const present = buildPresentCommand(buffer);
    const result = await present(["run-form", "invoice", "--data", '{"customer":"ACME","amount":12}'], ctx);
    expect(result.exitCode).toBe(0);
    expect(buffer[0]).toMatchObject({ type: "run-form", ref: "invoice", data: { customer: "ACME", amount: 12 } });
    expect(buffer[0]?.summary).toBe(
      "Run form for workflow invoice with proposed customer, amount: the user checks the payload and starts the run in the card",
    );
    expect((await present(["run-form", "nope"], ctx)).stderr).toContain("Workflow not found: nope");
  });
});
