/**
 * The user's decisions about a workflow: approving the definition in its file,
 * discarding a change, going back to a version, and switching automatic starts. Shared by the workflow
 * list, the detail page and the chat's workflow card.
 *
 * @module
 */

import { responseError } from "../http";

/** Outcome of a decision: done, or the server's reason (or the network error). */
export type DecisionResult = { ok: true } | { ok: false; error: string };

/** Sends a decision about a workflow to the server. */
async function decide(
  fetcher: typeof fetch,
  name: string,
  method: "POST" | "PATCH",
  action: "approve" | "discard" | "restore" | "auto-start",
  body: Record<string, unknown>,
): Promise<DecisionResult> {
  try {
    const res = await fetcher(`/ext/workflows/${encodeURIComponent(name)}/${action}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok ? { ok: true } : { ok: false, error: await responseError(res) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Approves the definition the user sees. The server refuses when the file
 * holds another one by now, e.g. because the agent changed it meanwhile.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @param hash - `approval.hash` of the definition the user sees
 * @param autoStart - Also turns automatic starts on or off; left as they are when omitted
 * @returns `ok`, or why it was refused
 */
export function approveWorkflow(
  fetcher: typeof fetch,
  name: string,
  hash: string,
  autoStart?: boolean,
): Promise<DecisionResult> {
  return decide(fetcher, name, "POST", "approve", { hash, ...(autoStart === undefined ? {} : { autoStart }) });
}

/**
 * Discards the change the user sees: the file becomes the approved version again.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @param hash - `approval.hash` of the definition the user sees
 * @returns `ok`, or why it was refused
 */
export function discardWorkflowChange(fetcher: typeof fetch, name: string, hash: string): Promise<DecisionResult> {
  return decide(fetcher, name, "POST", "discard", { hash });
}

/**
 * Goes back to a version: the file becomes that version, which is approved.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @param version - Number of the version
 * @param hash - Hash of the file the user sees, or `null` when there is no usable file
 * @returns `ok`, or why it was refused
 */
export function restoreWorkflowVersion(
  fetcher: typeof fetch,
  name: string,
  version: number,
  hash: string | null,
): Promise<DecisionResult> {
  return decide(fetcher, name, "POST", "restore", { version, hash });
}

/**
 * Switches the automatic starts of a workflow (trigger, other workflows, portal).
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @param autoStart - The new state
 * @returns `ok`, or why it was refused
 */
export function setWorkflowAutoStart(fetcher: typeof fetch, name: string, autoStart: boolean): Promise<DecisionResult> {
  return decide(fetcher, name, "PATCH", "auto-start", { autoStart });
}
