/**
 * Payload sources for the "Run with payload" dialog: the payload last used for
 * a workflow (kept per user in the browser) and the trigger payload of an
 * earlier run.
 *
 * @module
 */

const STORAGE_KEY_PREFIX = "workflow-last-payload";

/** Payloads longer than this (characters of JSON text) are not remembered. */
export const MAX_REMEMBERED_PAYLOAD_CHARS = 64 * 1024;

/**
 * The storage key of a user's last payload for a workflow.
 *
 * @param userId - The signed-in user's id
 * @param workflow - Workflow name
 * @returns The key
 */
function storageKey(userId: string, workflow: string): string {
  return `${STORAGE_KEY_PREFIX}:${userId}:${workflow}`;
}

/**
 * Reads the payload a user last started a workflow with.
 *
 * @param storage - Where payloads are kept (`localStorage`)
 * @param userId - The signed-in user's id; nothing is read without one
 * @param workflow - Workflow name
 * @returns The payload as JSON text, or null when none is remembered
 */
export function loadLastPayload(storage: Storage, userId: string | undefined, workflow: string): string | null {
  if (!userId) return null;
  try {
    return storage.getItem(storageKey(userId, workflow));
  } catch {
    return null;
  }
}

/**
 * Remembers the payload a user started a workflow with, formatted as JSON.
 * Payloads above {@link MAX_REMEMBERED_PAYLOAD_CHARS} are skipped, and a full
 * or unavailable storage is ignored.
 *
 * @param storage - Where payloads are kept (`localStorage`)
 * @param userId - The signed-in user's id; nothing is stored without one
 * @param workflow - Workflow name
 * @param payload - The parsed payload the run starts with
 */
export function saveLastPayload(
  storage: Storage,
  userId: string | undefined,
  workflow: string,
  payload: unknown,
): void {
  if (!userId) return;
  const text = JSON.stringify(payload, null, 2);
  if (text === undefined || text.length > MAX_REMEMBERED_PAYLOAD_CHARS) return;
  try {
    storage.setItem(storageKey(userId, workflow), text);
  } catch {
    /* quota exceeded or storage disabled: the dialog falls back to the schema skeleton */
  }
}

/** Result of loading a run's trigger payload. */
export type RunPayloadResult =
  | { ok: true; payload: unknown }
  | { ok: false; reason: "hidden" }
  | { ok: false; reason: "failed"; error: string };

/**
 * Loads the payload a run was started with. The server returns it only to the
 * run's starter and to admins; everyone else gets `reason: "hidden"`.
 *
 * @param fetcher - Authenticated fetch
 * @param runId - The run
 * @returns The payload (null when the run had none), or why it is not available
 */
export async function fetchRunPayload(
  fetcher: (input: string, init?: RequestInit) => Promise<Response>,
  runId: string,
): Promise<RunPayloadResult> {
  try {
    const res = await fetcher(`/ext/workflows/runs/${encodeURIComponent(runId)}?include=results`);
    if (!res.ok) return { ok: false, reason: "failed", error: `HTTP ${res.status}` };
    const detail = (await res.json()) as { triggerPayload?: unknown; resultsHidden?: boolean };
    if (detail.resultsHidden === true) return { ok: false, reason: "hidden" };
    return { ok: true, payload: detail.triggerPayload ?? null };
  } catch (err) {
    return { ok: false, reason: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}
