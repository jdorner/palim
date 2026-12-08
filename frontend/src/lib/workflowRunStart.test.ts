import { describe, expect, test } from "bun:test";
import { startWorkflowRun } from "./workflowRunStart";

type Call = { url: string; init?: RequestInit };

function fakeFetch(response: Response | Error, calls: Call[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
}

describe("startWorkflowRun", () => {
  test("returns the new run id", async () => {
    const res = new Response(JSON.stringify({ ok: true, workflowRunId: "run-1" }), { status: 202 });
    expect(await startWorkflowRun(fakeFetch(res), "report", undefined)).toEqual({ ok: true, runId: "run-1" });
  });

  test("sends no body without a payload", async () => {
    const calls: Call[] = [];
    await startWorkflowRun(fakeFetch(new Response("{}", { status: 202 }), calls), "report", undefined);
    expect(calls[0]?.url).toBe("/ext/workflows/run/report");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  test("sends the payload as JSON", async () => {
    const calls: Call[] = [];
    await startWorkflowRun(fakeFetch(new Response("{}", { status: 202 }), calls), "report", { a: 1 });
    expect(calls[0]?.init?.body).toBe('{"a":1}');
    expect(calls[0]?.init?.headers).toEqual({ "Content-Type": "application/json" });
  });

  test("encodes the workflow name", async () => {
    const calls: Call[] = [];
    await startWorkflowRun(fakeFetch(new Response("{}", { status: 202 }), calls), "a b", undefined);
    expect(calls[0]?.url).toBe("/ext/workflows/run/a%20b");
  });

  test("returns the server's reason when refused", async () => {
    const res = new Response(JSON.stringify({ error: "Workflow not found: x" }), { status: 404 });
    expect(await startWorkflowRun(fakeFetch(res), "x", undefined)).toEqual({
      ok: false,
      error: "Workflow not found: x",
    });
  });

  test("falls back to the status for a body without an error", async () => {
    const res = new Response("oops", { status: 500 });
    expect(await startWorkflowRun(fakeFetch(res), "x", undefined)).toEqual({ ok: false, error: "HTTP 500" });
  });

  test("fails when the response has no run id", async () => {
    const res = new Response("{}", { status: 202 });
    expect(await startWorkflowRun(fakeFetch(res), "x", undefined)).toEqual({ ok: false, error: "HTTP 202" });
  });

  test("returns a network error", async () => {
    expect(await startWorkflowRun(fakeFetch(new TypeError("Failed to fetch")), "x", undefined)).toEqual({
      ok: false,
      error: "Failed to fetch",
    });
  });
});
