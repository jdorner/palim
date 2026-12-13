/**
 * Shared `GET /ext/workflows/:name` for the chat cards. Cards that ask for the
 * same workflow while a request for it is in flight share that request: a chat
 * with a workflow card and several run cards mounts them all at once and would
 * otherwise load the same definition once per card.
 *
 * Only requests in flight are shared, never finished responses: an entry is
 * dropped when its request settles, so a later load always asks the server.
 *
 * @module
 */

import { responseError } from "../http";

/** Outcome of {@link fetchWorkflow}. */
export type WorkflowFetchResult =
  | {
      kind: "ok";
      /** The parsed response, shared by every caller of the request: read it, never change it. */
      workflow: Readonly<Record<string, unknown>>;
    }
  | { kind: "gone" }
  | { kind: "error"; error: string };

const inFlight = new Map<string, Promise<WorkflowFetchResult>>();

/**
 * Loads a workflow, joining a request for it that is already in flight.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @returns The workflow, `gone` when the API answers 404, or the error
 */
export function fetchWorkflow(fetcher: typeof fetch, name: string): Promise<WorkflowFetchResult> {
  const pending = inFlight.get(name);
  if (pending) return pending;
  const request = load(fetcher, name).finally(() => {
    if (inFlight.get(name) === request) inFlight.delete(name);
  });
  inFlight.set(name, request);
  return request;
}

/**
 * Stops sharing requests already in flight, so the next {@link fetchWorkflow}
 * asks the server again. Called when workflows changed: a request started
 * before the change may answer with the old definition.
 *
 * @param name - The changed workflow; all workflows when omitted
 */
export function forgetWorkflowFetches(name?: string): void {
  if (name === undefined) inFlight.clear();
  else inFlight.delete(name);
}

/**
 * Performs one request (see {@link fetchWorkflow}).
 *
 * @param fetcher - Fetch function
 * @param name - Workflow name
 * @returns The outcome; never rejects
 */
async function load(fetcher: typeof fetch, name: string): Promise<WorkflowFetchResult> {
  try {
    const res = await fetcher(`/ext/workflows/${encodeURIComponent(name)}`);
    if (res.status === 404) return { kind: "gone" };
    if (!res.ok) return { kind: "error", error: await responseError(res) };
    return { kind: "ok", workflow: (await res.json()) as Record<string, unknown> };
  } catch (err) {
    return { kind: "error", error: err instanceof Error ? err.message : String(err) };
  }
}
