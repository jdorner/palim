import { describe, expect, test } from "bun:test";
import { fetchWorkflow, forgetWorkflowFetches } from "./workflowFetch";

/** A fetch whose responses resolve only when released, counting its calls. */
function gatedFetch(response: () => Response) {
  const calls: string[] = [];
  const gates: Array<() => void> = [];
  const fetcher = ((url: string) => {
    calls.push(url);
    return new Promise<Response>((resolve) => gates.push(() => resolve(response())));
  }) as unknown as typeof fetch;
  return {
    fetcher,
    calls,
    release: () => {
      for (const open of gates.splice(0)) open();
    },
    releaseFirst: () => gates.shift()?.(),
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("fetchWorkflow", () => {
  test("callers share a request in flight", async () => {
    const { fetcher, calls, release } = gatedFetch(() => json({ name: "daily" }));
    const first = fetchWorkflow(fetcher, "daily");
    const second = fetchWorkflow(fetcher, "daily");
    release();
    expect(await first).toEqual({ kind: "ok", workflow: { name: "daily" } });
    expect(await second).toBe(await first);
    expect(calls).toEqual(["/ext/workflows/daily"]);
  });

  test("a finished request is not reused", async () => {
    const { fetcher, calls, release } = gatedFetch(() => json({ name: "daily" }));
    const first = fetchWorkflow(fetcher, "daily");
    release();
    await first;
    const second = fetchWorkflow(fetcher, "daily");
    release();
    await second;
    expect(calls).toHaveLength(2);
  });

  test("a forgotten request is not joined", async () => {
    const { fetcher, calls, release, releaseFirst } = gatedFetch(() => json({ name: "daily" }));
    const old = fetchWorkflow(fetcher, "daily");
    forgetWorkflowFetches();
    const fresh = fetchWorkflow(fetcher, "daily");
    expect(fresh).not.toBe(old);
    // The old request settling must not drop the fresh one.
    releaseFirst();
    await old;
    expect(fetchWorkflow(fetcher, "daily")).toBe(fresh);
    release();
    await fresh;
    expect(calls).toHaveLength(2);
  });

  test("a missing workflow is gone, other failures are errors", async () => {
    const gone = gatedFetch(() => new Response("{}", { status: 404 }));
    const p1 = fetchWorkflow(gone.fetcher, "a");
    gone.release();
    expect(await p1).toEqual({ kind: "gone" });

    const failing = gatedFetch(() => json({ error: "boom" }, 500));
    const p2 = fetchWorkflow(failing.fetcher, "b");
    failing.release();
    expect(await p2).toEqual({ kind: "error", error: "boom" });

    const throwing = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    expect(await fetchWorkflow(throwing, "c")).toEqual({ kind: "error", error: "offline" });
  });
});
