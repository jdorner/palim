import { describe, expect, test } from "bun:test";
import { finalResults, loadRun } from "./runCard";

type Routes = Record<string, Response>;

function fakeFetch(routes: Routes, calls: string[] = []): typeof fetch {
  return (async (url: string) => {
    calls.push(url);
    return routes[url]?.clone() ?? new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const definition = {
  steps: { fetch: { type: "agent" }, gate: { type: "if" }, mail: { type: "agent" }, log: { type: "agent" } },
  edges: [
    { from: "fetch", to: "gate" },
    { from: "gate", to: "mail", branch: "then" },
    { from: "gate", to: "log", branch: "else" },
  ],
};

const detail = {
  runId: "r1",
  workflowName: "daily",
  status: "completed",
  chosenBranches: { gate: "then" },
  definition,
  steps: [
    { slug: "fetch", type: "agent", status: "completed", jobId: "j1", result: "rows" },
    { slug: "mail", type: "agent", status: "completed", jobId: "j2", result: { sent: true } },
  ],
};

describe("loadRun", () => {
  test("loads the run with results and the definition it executes, in one request", async () => {
    const calls: string[] = [];
    const result = await loadRun(fakeFetch({ "/ext/workflows/runs/r1?include=results": json(detail) }, calls), "r1");
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(result.run.results).toEqual({ fetch: "rows", mail: { sent: true } });
    expect(result.run.detail.steps[0]).not.toHaveProperty("result");
    expect(result.run.definition?.edges).toHaveLength(3);
    expect(calls).toEqual(["/ext/workflows/runs/r1?include=results"]);
  });

  test("keeps hidden results out", async () => {
    const calls: string[] = [];
    const result = await loadRun(
      fakeFetch({ "/ext/workflows/runs/r1?include=results": json({ ...detail, resultsHidden: true }) }, calls),
      "r1",
    );
    expect(result.kind === "ok" && result.run.resultsHidden).toBe(true);
    expect(result.kind === "ok" && result.run.results).toBeNull();
    expect(calls).toHaveLength(1);
  });

  test("a missing run is gone, other failures are errors", async () => {
    expect(await loadRun(fakeFetch({}), "r1")).toEqual({ kind: "gone" });
    const failing = fakeFetch({ "/ext/workflows/runs/r1?include=results": json({ error: "boom" }, 500) });
    expect(await loadRun(failing, "r1")).toEqual({ kind: "error", error: "boom" });
  });

  test("a run without a known definition has none", async () => {
    const result = await loadRun(
      fakeFetch({ "/ext/workflows/runs/r1?include=results": json({ ...detail, definition: null }) }),
      "r1",
    );
    expect(result.kind === "ok" && result.run.definition).toBeNull();
  });
});

describe("finalResults", () => {
  test("shows the results of the terminal steps that produced one", () => {
    expect(finalResults(definition, { fetch: "rows", mail: { sent: true } })).toEqual([["mail", { sent: true }]]);
  });
});
