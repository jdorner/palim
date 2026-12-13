/**
 * Activates a draft workflow. Shared by the workflow detail page and the
 * chat's workflow card.
 *
 * @module
 */

import { responseError } from "../http";

/** Outcome of {@link activateWorkflow}. */
export type ActivateResult = { ok: true } | { ok: false; error: string };

/**
 * Activates a draft. The server removes only the `draft` member of the file as
 * it is on disk, so a definition changed since the caller loaded it (e.g. by
 * the agent) is activated as it is, not overwritten.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @returns `ok`, or the server's reason (or the network error)
 */
export async function activateWorkflow(fetcher: typeof fetch, name: string): Promise<ActivateResult> {
  try {
    const res = await fetcher(`/ext/workflows/${encodeURIComponent(name)}/draft`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft: false }),
    });
    return res.ok ? { ok: true } : { ok: false, error: await responseError(res) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
