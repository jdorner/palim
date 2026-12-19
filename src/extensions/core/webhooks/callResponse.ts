/**
 * HTTP responses for webhook calls that a workflow answers.
 *
 * @module
 */

import type { WebhookCallState } from "@src/web/webhookWorkflows";

/** Seconds a caller should wait between two requests to the status URL. */
const RETRY_AFTER_S = 5;

/** Statuses that must not have a body; `Response` refuses one. */
const NO_BODY_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

/**
 * Builds the response that tells a caller how far its call is. A finished
 * call gets the workflow's own answer. A failure is reported without its
 * reason, which can hold internal details.
 *
 * @param state - The state of the call
 * @param pending - Extra fields for a call that is still running (run ID and status URL)
 * @returns The HTTP response
 */
export function callStateResponse(state: WebhookCallState, pending: Record<string, string> = {}): Response {
  const noStore = { "cache-control": "no-store" };
  switch (state.kind) {
    case "running":
      return Response.json(
        { ok: true, status: "running", ...pending },
        { status: 202, headers: { ...noStore, "retry-after": String(RETRY_AFTER_S) } },
      );
    case "failed":
      return Response.json({ error: "The workflow failed before it answered" }, { status: 500, headers: noStore });
    case "unanswered":
      return Response.json({ ok: true, message: "The workflow ended without an answer" }, { headers: noStore });
    case "answered": {
      const { status, headers, body } = state.response;
      return new Response(body === "" || NO_BODY_STATUSES.has(status) ? null : body, {
        status,
        headers: {
          ...noStore,
          ...headers,
          // The body can contain data from outside and is served from the
          // origin of the Palim UI: a browser must not run it as a page there.
          "content-security-policy": "sandbox",
          "x-content-type-options": "nosniff",
        },
      });
    }
  }
}
