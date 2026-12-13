/**
 * Helpers of the chat cards `schedule`, `webhook` and `run-form`: reading the
 * agent's proposal, the interval and preview of a schedule form, webhook
 * secrets, and the starting payload of a run form.
 *
 * @module
 */

import type { OutputSchemaShorthand } from "$shared/workflows";
import { payloadSkeleton } from "../schema/payloadSkeleton";

/**
 * Reads a finite number field of a proposal.
 *
 * @param data - The entry's `data`
 * @param key - The field
 * @returns The value, or undefined when absent or not a finite number
 */
export function proposalNumber(data: Record<string, unknown> | undefined, key: string): number | undefined {
  const value = data?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Units of the interval field of a schedule form. */
export type IntervalUnit = "s" | "min" | "h";

const UNIT_MS: Record<IntervalUnit, number> = { s: 1000, min: 60_000, h: 3_600_000 };

/**
 * Splits an interval into the largest unit that divides it evenly.
 *
 * @param ms - The interval in ms
 * @returns Amount and unit, e.g. `{ amount: 15, unit: "min" }` for 900000
 */
export function splitInterval(ms: number): { amount: number; unit: IntervalUnit } {
  for (const unit of ["h", "min"] as const) {
    if (ms >= UNIT_MS[unit] && ms % UNIT_MS[unit] === 0) return { amount: ms / UNIT_MS[unit], unit };
  }
  return { amount: Math.max(1, Math.round(ms / 1000)), unit: "s" };
}

/**
 * Turns an interval field back into ms.
 *
 * @param amount - The amount the user typed
 * @param unit - Its unit
 * @returns The interval in ms, or undefined when the amount is not a positive number
 */
export function joinInterval(amount: number, unit: IntervalUnit): number | undefined {
  return Number.isFinite(amount) && amount > 0 ? Math.round(amount * UNIT_MS[unit]) : undefined;
}

/**
 * Builds the query of `GET /ext/scheduler/preview`.
 *
 * @param spec - A cron pattern (with timezone) or an interval
 * @param count - How many runs to list
 * @returns The query string, without `?`
 */
export function previewQuery(spec: { pattern?: string; every?: number; tz?: string }, count: number): string {
  const query = new URLSearchParams();
  if (spec.pattern) query.set("pattern", spec.pattern);
  else if (spec.every) query.set("every", String(spec.every));
  if (spec.pattern && spec.tz) query.set("tz", spec.tz);
  query.set("count", String(count));
  return query.toString();
}

/**
 * Generates a random webhook secret to paste into the sender.
 *
 * @param bytes - Random bytes (the secret has twice as many hex digits)
 * @returns The secret as hex
 */
export function generateWebhookSecret(bytes = 24): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The starting payload of a run form: the trigger's skeleton with the
 * proposed values over it.
 *
 * @param schema - The trigger's `outputSchema` shorthand, if any
 * @param proposal - The agent's proposed values
 * @returns The payload object
 */
export function initialPayload(
  schema: OutputSchemaShorthand | undefined,
  proposal: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return { ...payloadSkeleton(schema), ...(proposal ?? {}) };
}

const listeners = new Set<() => void>();

/**
 * Subscribes to changes of any webhook (created, changed, deleted).
 *
 * @param listener - Called after each change
 * @returns A function that unsubscribes
 */
export function onWebhooksChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells the subscribers that webhooks changed (from the WebSocket event). */
export function notifyWebhooksChanged(): void {
  for (const listener of listeners) listener();
}
