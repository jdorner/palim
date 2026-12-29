import { describe, expect, test } from "bun:test";
import type { WorkflowLoadError } from "@shared/workflows";
import { allowsAll, createAllowCheck } from "./allowList";
import { callTool, type ToolDeps, type ToolResult } from "./tools";
import { type RunDetail, type WorkflowSummary, WorkflowsApiError, type WorkflowsClient } from "./workflowsClient";

const WORKFLOWS: WorkflowSummary[] = [
  {
    name: "motd",
    description: "Message of the day",
    trigger: { type: "manual" },
    approval: { state: "approved" },
    autoStart: true,
    stepCount: 1,
    activeRuns: 0,
    completedRuns: 2,
    failedRuns: 0,
  },
  {
    name: "secret-cleanup",
    trigger: { type: "schedule" },
    approval: { state: "approved" },
    autoStart: true,
    stepCount: 3,
    activeRuns: 0,
    completedRuns: 0,
    failedRuns: 0,
  },
];

function run(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    runId: "r1",
    workflowName: "motd",
    status: "completed",
    steps: [{ slug: "say", type: "agent", status: "completed", result: { text: "hi" } }],
    ...overrides,
  };
}

/** Fake workflows client recording calls; runs are served from a queue (last one repeats). */
function fakeClient(runs: RunDetail[] = [run()], loadErrors: WorkflowLoadError[] | Error = []) {
  const calls: string[] = [];
  const client: WorkflowsClient = {
    listWorkflows: async () => {
      calls.push("list");
      return WORKFLOWS;
    },
    listLoadErrors: async () => {
      calls.push("load-errors");
      if (loadErrors instanceof Error) throw loadErrors;
      return loadErrors;
    },
    getWorkflow: async (name) => {
      calls.push(`get ${name}`);
      if (!WORKFLOWS.some((w) => w.name === name)) throw new WorkflowsApiError(404, "Workflow not found");
      return {
        name,
        approval: { state: "approved" },
        autoStart: true,
        trigger: { type: "manual" },
        steps: { say: { type: "agent" } },
        edges: [],
        runs: [{ runId: "r1", status: "completed", startedAt: 0, completedAt: 1000 }],
        outputSchemas: { trigger: { type: "object", properties: { topic: { type: "string" } } } },
      };
    },
    startWorkflow: async (name, payload) => {
      calls.push(`start ${name} ${JSON.stringify(payload)}`);
      if (name === "forbidden") throw new WorkflowsApiError(403, "Forbidden");
      return { workflowRunId: "r-new" };
    },
    getRun: async (runId) => {
      calls.push(`run ${runId}`);
      return runs.length > 1 ? runs.shift()! : runs[0]!;
    },
    signalStep: async (runId, slug, payload) => {
      calls.push(`signal ${runId} ${slug} ${JSON.stringify(payload)}`);
      return { accepted: true };
    },
  };
  return { client, calls };
}

function deps(client: WorkflowsClient, patterns: string[] = [], extra: Partial<ToolDeps> = {}): ToolDeps {
  return {
    client,
    isAllowed: createAllowCheck(patterns),
    allowsAll: allowsAll(patterns),
    maxResultChars: 10000,
    runUrl: (wf, id) => `http://palim/#/workflows/${wf}/runs/${id}`,
    sleep: async () => {},
    ...extra,
  };
}

function parse(result: ToolResult): unknown {
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0]?.text ?? "null");
}

describe("list_workflows", () => {
  test("lists all workflows without restriction", async () => {
    const { client } = fakeClient();
    const list = parse(await callTool(deps(client), "list_workflows")) as { name: string; triggerType: string }[];
    expect(list.map((w) => w.name)).toEqual(["motd", "secret-cleanup"]);
    expect(list[0]?.triggerType).toBe("manual");
  });

  test("hides workflows outside the allow-list", async () => {
    const { client } = fakeClient();
    const list = parse(await callTool(deps(client, ["workflow:motd"]), "list_workflows")) as { name: string }[];
    expect(list.map((w) => w.name)).toEqual(["motd"]);
  });

  const LOAD_ERRORS: WorkflowLoadError[] = [
    { file: "report.json5", name: "report", error: "steps.a: unknown step type" },
    { file: "motd.json5", name: "motd-v2", unloaded: "motd", error: "edges: cycle a -> a" },
    { file: "broken.json5", error: "Invalid JSON5 at line 3" },
  ];

  test("lists invalid workflow files after the loaded ones", async () => {
    const { client } = fakeClient(undefined, LOAD_ERRORS);
    const list = parse(await callTool(deps(client), "list_workflows")) as Record<string, unknown>[];
    expect(list.map((w) => w.name)).toEqual(["motd", "secret-cleanup", "report", "motd-v2", undefined]);
    expect(list.slice(2)).toEqual([
      { name: "report", loaded: false, file: "report.json5", error: "steps.a: unknown step type" },
      { name: "motd-v2", loaded: false, file: "motd.json5", error: "edges: cycle a -> a", unloaded: "motd" },
      { loaded: false, file: "broken.json5", error: "Invalid JSON5 at line 3" },
    ]);
  });

  test("applies the allow-list to invalid files by name or former name", async () => {
    const { client } = fakeClient(undefined, LOAD_ERRORS);
    const list = parse(await callTool(deps(client, ["workflow:motd"]), "list_workflows")) as Record<string, unknown>[];
    expect(list.map((w) => w.file ?? w.name)).toEqual(["motd", "motd.json5"]);
  });

  test("lists files without a readable name only when every workflow is allowed", async () => {
    const { client } = fakeClient(undefined, LOAD_ERRORS);
    const all = parse(await callTool(deps(client, ["workflow:*"]), "list_workflows")) as Record<string, unknown>[];
    expect(all.some((w) => w.file === "broken.json5")).toBe(true);
    const prefix = parse(await callTool(deps(client, ["workflow:m*"]), "list_workflows")) as Record<string, unknown>[];
    expect(prefix.map((w) => w.file ?? w.name)).toEqual(["motd", "motd.json5"]);
  });

  test("still lists the workflows when the load-errors route fails", async () => {
    const { client } = fakeClient(undefined, new WorkflowsApiError(404, "Not found"));
    const list = parse(await callTool(deps(client), "list_workflows")) as { name: string }[];
    expect(list.map((w) => w.name)).toEqual(["motd", "secret-cleanup"]);
  });
});

describe("get_workflow / list_runs", () => {
  test("returns the payload schema and recent runs", async () => {
    const { client } = fakeClient();
    const wf = parse(await callTool(deps(client), "get_workflow", { name: "motd" })) as Record<string, unknown>;
    expect(wf.payloadSchema).toEqual({ type: "object", properties: { topic: { type: "string" } } });
    expect(wf.recentRuns).toEqual([
      {
        runId: "r1",
        status: "completed",
        startedAt: "1970-01-01T00:00:00.000Z",
        completedAt: "1970-01-01T00:00:01.000Z",
      },
    ]);
  });

  test("a blocked workflow is not found and never fetched", async () => {
    const { client, calls } = fakeClient();
    const result = await callTool(deps(client, ["workflow:motd"]), "list_runs", { name: "secret-cleanup" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("Workflow not found");
    expect(calls).toEqual([]);
  });

  test("route errors become tool errors", async () => {
    const { client } = fakeClient();
    const result = await callTool(deps(client), "get_workflow", { name: "missing" });
    expect(result).toEqual({ content: [{ type: "text", text: "Workflow not found" }], isError: true });
  });

  test("missing arguments are tool errors", async () => {
    const { client } = fakeClient();
    const result = await callTool(deps(client), "get_workflow", {});
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("Missing argument: name");
  });
});

describe("start_workflow", () => {
  test("starts a run with the payload and returns its id and link", async () => {
    const { client, calls } = fakeClient();
    const res = parse(await callTool(deps(client), "start_workflow", { name: "motd", payload: { topic: "x" } }));
    expect(res).toEqual({
      runId: "r-new",
      workflow: "motd",
      status: "running",
      url: "http://palim/#/workflows/motd/runs/r-new",
    });
    expect(calls).toEqual(['start motd {"topic":"x"}']);
  });

  test("permission errors of the run-as user surface as tool errors", async () => {
    const { client } = fakeClient();
    const result = await callTool(deps(client), "start_workflow", { name: "forbidden" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("Forbidden");
  });

  test("refuses workflows outside the allow-list", async () => {
    const { client, calls } = fakeClient();
    const result = await callTool(deps(client, ["workflow:motd"]), "start_workflow", { name: "secret-cleanup" });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

describe("get_run", () => {
  test("returns status, failure reason, and step results", async () => {
    const { client } = fakeClient([run({ status: "failed", failureReason: "boom" })]);
    const res = parse(await callTool(deps(client), "get_run", { runId: "r1" })) as Record<string, unknown>;
    expect(res.status).toBe("failed");
    expect(res.failureReason).toBe("boom");
    expect(res.steps).toEqual([{ slug: "say", type: "agent", status: "completed", result: { text: "hi" } }]);
  });

  test("waits while the run is running", async () => {
    const { client, calls } = fakeClient([run({ status: "running" }), run({ status: "running" }), run()]);
    const res = parse(await callTool(deps(client), "get_run", { runId: "r1", waitSeconds: 5 })) as { status: string };
    expect(res.status).toBe("completed");
    expect(calls).toEqual(["run r1", "run r1", "run r1"]);
  });

  test("does not wait without waitSeconds", async () => {
    const { client, calls } = fakeClient([run({ status: "running" }), run()]);
    const res = parse(await callTool(deps(client), "get_run", { runId: "r1" })) as { status: string };
    expect(res.status).toBe("running");
    expect(calls).toEqual(["run r1"]);
  });

  test("truncates results over the budget", async () => {
    const big = "x".repeat(500);
    const { client } = fakeClient([
      run({
        steps: [
          { slug: "a", type: "noop", status: "completed", result: "small" },
          { slug: "b", type: "noop", status: "completed", result: big },
        ],
      }),
    ]);
    const res = parse(await callTool(deps(client, [], { maxResultChars: 100 }), "get_run", { runId: "r1" })) as {
      steps: { result: unknown }[];
    };
    expect(res.steps[0]?.result).toBe("small");
    expect(res.steps[1]?.result).toEqual({ truncated: true, size: 502, preview: JSON.stringify(big).slice(0, 93) });
  });

  test("shows what a waiting step expects", async () => {
    const schema = { type: "object", properties: { ok: { type: "boolean" } } };
    const { client } = fakeClient([
      run({
        status: "waiting-signal",
        steps: [
          {
            slug: "approve",
            type: "waitFor",
            status: "waiting-signal",
            waitEvent: "approved",
            waitInputSchema: schema,
          },
        ],
      }),
    ]);
    const res = parse(await callTool(deps(client), "get_run", { runId: "r1" })) as { steps: unknown[] };
    expect(res.steps[0]).toEqual({
      slug: "approve",
      type: "waitFor",
      status: "waiting-signal",
      waitEvent: "approved",
      waitInputSchema: schema,
    });
  });

  test("runs of blocked workflows are not found", async () => {
    const { client } = fakeClient([run({ workflowName: "secret-cleanup" })]);
    const result = await callTool(deps(client, ["workflow:motd"]), "get_run", { runId: "r1" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("Run not found");
  });
});

describe("signal_run", () => {
  test("delivers the payload to the waiting step", async () => {
    const { client, calls } = fakeClient();
    const res = parse(
      await callTool(deps(client), "signal_run", { runId: "r1", step: "approve", payload: { ok: true } }),
    );
    expect(res).toEqual({ accepted: true, runId: "r1", step: "approve" });
    expect(calls).toEqual(["run r1", 'signal r1 approve {"ok":true}']);
  });

  test("refuses runs of blocked workflows before signalling", async () => {
    const { client, calls } = fakeClient([run({ workflowName: "secret-cleanup" })]);
    const result = await callTool(deps(client, ["workflow:motd"]), "signal_run", { runId: "r1", step: "approve" });
    expect(result.isError).toBe(true);
    expect(calls).toEqual(["run r1"]);
  });
});

test("unknown tools are tool errors", async () => {
  const { client } = fakeClient();
  const result = await callTool(deps(client), "delete_everything");
  expect(result.isError).toBe(true);
});
