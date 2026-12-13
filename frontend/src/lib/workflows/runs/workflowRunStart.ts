/**
 * Starts a workflow run from the operator UI. Shared by the workflow list and
 * the workflow detail page, so both report a refused or failed start the same
 * way instead of failing silently.
 *
 * @module
 */

import { responseError } from "../../http";

/** Outcome of {@link startWorkflowRun}. */
export type RunStartResult = { ok: true; runId: string } | { ok: false; error: string };

/**
 * Starts a run of a workflow. Without a payload the request has no body; with
 * one, the payload is sent as the JSON body.
 *
 * @param fetcher - Fetch function; callers pass `authFetch` (kept out of this
 *   module so it stays testable without a browser)
 * @param name - Workflow name
 * @param payload - The trigger payload, or undefined for a plain run
 * @returns The new run's id, or the server's reason (or the network error) when the start failed
 */
export async function startWorkflowRun(
  fetcher: typeof fetch,
  name: string,
  payload?: unknown,
): Promise<RunStartResult> {
  try {
    const res = await fetcher(`/ext/workflows/run/${encodeURIComponent(name)}`, {
      method: "POST",
      ...(payload === undefined
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }),
    });
    if (!res.ok) return { ok: false, error: await responseError(res) };
    const data = (await res.json().catch(() => null)) as { workflowRunId?: unknown } | null;
    if (typeof data?.workflowRunId !== "string") return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true, runId: data.workflowRunId };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
