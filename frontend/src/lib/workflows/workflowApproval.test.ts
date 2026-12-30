import { describe, expect, test } from "bun:test";
import {
  approveWorkflow,
  discardWorkflowChange,
  restoreWorkflowVersion,
  setWorkflowAutoStart,
} from "./workflowApproval";

/** A fetch that records its calls as `METHOD url body` and answers with `response`. */
function fakeFetch(response: Response | Error, calls: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url} ${init?.body}`);
    if (response instanceof Error) throw response;
    return response;
  }) as unknown as typeof fetch;
}

describe("workflow decisions", () => {
  test("send what the user saw, and the switch only when it was chosen", async () => {
    const calls: string[] = [];
    const ok = fakeFetch(new Response("{}"), calls);
    await approveWorkflow(ok, "report", "h1");
    await approveWorkflow(ok, "report", "h1", true);
    await discardWorkflowChange(ok, "report", "h1");
    await restoreWorkflowVersion(ok, "report", 3, null);
    expect(await setWorkflowAutoStart(ok, "report", false)).toEqual({ ok: true });
    expect(calls).toEqual([
      'POST /ext/workflows/report/approve {"hash":"h1"}',
      'POST /ext/workflows/report/approve {"hash":"h1","autoStart":true}',
      'POST /ext/workflows/report/discard {"hash":"h1"}',
      'POST /ext/workflows/report/restore {"version":3,"hash":null}',
      'PATCH /ext/workflows/report/auto-start {"autoStart":false}',
    ]);
  });

  test("report the server's reason or the network error", async () => {
    const changed = new Response(JSON.stringify({ error: "The workflow file has changed" }), { status: 409 });
    expect(await approveWorkflow(fakeFetch(changed), "report", "h1")).toEqual({
      ok: false,
      error: "The workflow file has changed",
    });
    expect(await discardWorkflowChange(fakeFetch(new Error("offline")), "report", "h1")).toEqual({
      ok: false,
      error: "offline",
    });
  });
});
