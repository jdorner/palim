/**
 * Hook through which the webhooks extension hands a received call to the
 * workflows extension and gets the answer for the caller back.
 *
 * The workflows extension registers itself on initialize. It decides which
 * workflows a call starts, whether one of them answers it (a
 * `webhook-response` step), and when the answer is there; the webhooks
 * extension turns the outcome into an HTTP response.
 *
 * @module
 */

/** The answer a `webhook-response` step gives to the caller of the webhook. */
export interface WebhookResponse {
  /** HTTP status code. */
  status: number;
  /** Response headers, including `content-type`. */
  headers: Record<string, string>;
  /** Response body (empty for none). */
  body: string;
}

/**
 * How far an answering call is:
 * - `running`: no answer yet, a run is still going
 * - `answered`: a `webhook-response` step ran
 * - `unanswered`: every run ended without reaching such a step
 * - `failed`: no answer, and a run failed
 */
export type WebhookCallState =
  { kind: "running" } | { kind: "answered"; response: WebhookResponse } | { kind: "unanswered" } | { kind: "failed" };

/** Outcome of a received call: `accepted` when none of its workflows answers calls. */
export type WebhookCallOutcome =
  | { kind: "accepted" }
  | {
      kind: "call";
      state: WebhookCallState;
      /** Random token that gives access to the call's state later (see {@link WebhookWorkflows.status}). */
      token: string;
      /** The run meant to answer (the first one when several could). */
      runId: string;
    };

/** A webhook call that passed authentication. */
export interface ReceivedWebhookCall {
  /** The webhook's slug. */
  slug: string;
  /** The parsed body. */
  payload: unknown;
  /** The webhook's owner, for whom the runs act. */
  initiatorUserId?: string;
  /** How long to wait for an answer, in milliseconds. */
  timeoutMs: number;
  /** Aborts when the caller disconnects. */
  signal?: AbortSignal;
}

/** What the workflows extension offers the webhook receiver. */
export interface WebhookWorkflows {
  /**
   * Whether a call to the webhook waits for a workflow's answer.
   *
   * @param slug - The webhook's slug
   * @returns True when a workflow it starts has a `webhook-response` step
   */
  answers(slug: string): boolean;
  /**
   * Starts the webhook's workflows and, when one of them answers calls, waits
   * for the answer, the end of the runs, or the time limit.
   *
   * @param call - The received call
   * @returns The outcome for the caller
   */
  receive(call: ReceivedWebhookCall): Promise<WebhookCallOutcome>;
  /**
   * The current state of an earlier call.
   *
   * @param token - The token from the call's outcome
   * @returns The state, or null for an unknown token or deleted runs
   */
  status(token: string): WebhookCallState | null;
}

let registered: WebhookWorkflows | null = null;

/**
 * Registers the workflows side (one registration; a later one replaces it).
 *
 * @param workflows - The workflows extension's implementation
 * @returns A function that removes the registration (call it on shutdown)
 */
export function registerWebhookWorkflows(workflows: WebhookWorkflows): () => void {
  registered = workflows;
  return () => {
    if (registered === workflows) registered = null;
  };
}

/**
 * The registered workflows side.
 *
 * @returns The implementation, or null when no workflows extension is loaded
 */
export function webhookWorkflows(): WebhookWorkflows | null {
  return registered;
}
