/**
 * Webhook calls that wait for a workflow's answer.
 *
 * A call is opened with the runs that may answer it. The first
 * `webhook-response` step of any of them answers it; the answer is stored, so
 * the caller can still fetch it when the call stopped waiting. A call's state
 * is always derived from that record and the run store, never kept in memory:
 * only the open connections ({@link waitForCall}) live in this process.
 *
 * @module
 */

import type { WebhookCallState, WebhookResponse } from "@src/web/webhookWorkflows";
import { eq, inArray } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import * as dagRunStore from "./dagRunStore";
import { workflowWebhookCalls } from "./webhookCallSchema";

let db: BunSQLiteDatabase<any>;

/** Wake-up callbacks of open connections, by the runs they wait for. */
const waiters = new Map<string, Set<() => void>>();

/**
 * Binds the store to a database. Must be called before any other function.
 *
 * @param database - The shared Drizzle database instance
 */
export function initWebhookCallStore(database: BunSQLiteDatabase<any>): void {
  db = database;
}

/** The ID a call is stored under. */
function callIdOf(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

const rowsOf = (callId: string) =>
  db.select().from(workflowWebhookCalls).where(eq(workflowWebhookCalls.callId, callId)).all();

/**
 * Opens a call. Must happen before its runs start, or a fast run could reach
 * its response step first.
 *
 * @param runIds - The runs that may answer (at least one)
 * @returns The random token under which the call's state can be read
 */
export function openCall(runIds: readonly string[]): string {
  const token = crypto.getRandomValues(new Uint8Array(32)).toHex();
  const callId = callIdOf(token);
  db.insert(workflowWebhookCalls)
    .values(runIds.map((runId) => ({ runId, callId })))
    .run();
  return token;
}

/**
 * Answers the call a run was started by.
 *
 * @param runId - The answering run
 * @param response - The answer
 * @returns `answered`, `already-answered` when an earlier step answered, or
 *   `no-call` when no webhook call waits for this run
 */
export function answerCall(runId: string, response: WebhookResponse): "answered" | "already-answered" | "no-call" {
  const row = db.select().from(workflowWebhookCalls).where(eq(workflowWebhookCalls.runId, runId)).get();
  if (!row) return "no-call";
  if (rowsOf(row.callId).some((r) => r.response !== null)) return "already-answered";
  db.update(workflowWebhookCalls)
    .set({ response: JSON.stringify(response) })
    .where(eq(workflowWebhookCalls.runId, runId))
    .run();
  wakeCallsOf(runId);
  return "answered";
}

/**
 * The current state of a call.
 *
 * @param token - The call's token
 * @returns The state, or null when the token is unknown or the call's runs were deleted
 */
export function callState(token: string): WebhookCallState | null {
  const rows = rowsOf(callIdOf(token));
  if (rows.length === 0) return null;
  const answer = rows.find((r) => r.response !== null)?.response;
  if (answer) return { kind: "answered", response: JSON.parse(answer) as WebhookResponse };
  // A run without a record could not be started.
  const statuses = rows.map((r) => dagRunStore.get(r.runId)?.status ?? "failed");
  if (statuses.some((status) => dagRunStore.isActiveRunStatus(status))) return { kind: "running" };
  return { kind: statuses.includes("failed") ? "failed" : "unanswered" };
}

/**
 * Waits until a call is answered or its runs ended.
 *
 * @param token - The call's token
 * @param runIds - The call's runs
 * @param timeoutMs - How long to wait at most
 * @param signal - Stops waiting early (the caller disconnected)
 * @returns The call's state; `running` when the time limit was reached or the wait was stopped
 */
export async function waitForCall(
  token: string,
  runIds: readonly string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<WebhookCallState> {
  // Deleted runs leave no state: nothing will answer any more.
  const state = () => callState(token) ?? ({ kind: "failed" } as const);
  const now = state();
  if (now.kind !== "running" || signal?.aborted) return now;

  const { promise, resolve } = Promise.withResolvers<WebhookCallState>();
  const wake = () => {
    const current = state();
    if (current.kind !== "running") resolve(current);
  };
  const stop = () => resolve(state());
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop, { once: true });
  for (const runId of runIds) {
    const set = waiters.get(runId) ?? new Set();
    waiters.set(runId, set.add(wake));
  }
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
    for (const runId of runIds) {
      const set = waiters.get(runId);
      set?.delete(wake);
      if (set?.size === 0) waiters.delete(runId);
    }
  }
}

/**
 * Lets the connections waiting for a run check their call again. Called when
 * a run answered, ended, or was deleted.
 *
 * @param runId - The run
 */
export function wakeCallsOf(runId: string): void {
  for (const wake of [...(waiters.get(runId) ?? [])]) wake();
}

/**
 * Deletes the call records of runs.
 *
 * @param runIds - The runs
 */
export function deleteByRunIds(runIds: readonly string[]): void {
  if (runIds.length === 0) return;
  db.delete(workflowWebhookCalls)
    .where(inArray(workflowWebhookCalls.runId, [...runIds]))
    .run();
}
