/**
 * Helpers of the setup chat cards (`connection`, `secret`, `variable`):
 * reading the agent's proposal and handling consumer pattern lists.
 *
 * @module
 */

import { missingConsumerPatterns } from "$shared/consumers";

/**
 * Splits a comma-separated consumer list as typed in a form.
 *
 * @param text - The list, e.g. `workflow:a, workflow:b`
 * @returns The non-empty, trimmed patterns
 */
export function parseConsumerList(text: string): string[] {
  return text
    .split(",")
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern !== "");
}

/**
 * An object's consumers plus the proposed ones it does not grant yet, for
 * prefilling an edit form.
 *
 * @param existing - The object's consumer patterns
 * @param proposed - The proposed patterns
 * @returns The merged list, existing patterns first
 */
export function mergeConsumers(existing: readonly string[], proposed: readonly string[]): string[] {
  return [...existing, ...missingConsumerPatterns(existing, proposed)];
}

/**
 * Reads a string field of a proposal.
 *
 * @param data - The entry's `data`
 * @param key - The field
 * @returns The value, or undefined when absent or not a string
 */
export function proposalString(data: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = data?.[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads the proposed consumer patterns.
 *
 * @param data - The entry's `data`
 * @returns The string items of `data.consumers`, or `[]`
 */
export function proposalConsumers(data: Record<string, unknown> | undefined): string[] {
  const value = data?.consumers;
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/**
 * Reads the proposed plain settings of a connection.
 *
 * @param data - The entry's `data`
 * @returns `data.config` when it is an object, else `{}`
 */
export function proposalConfig(data: Record<string, unknown> | undefined): Record<string, unknown> {
  const value = data?.config;
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const listeners = new Set<() => void>();

/**
 * Subscribes to changes of any connection (created, changed, signed in, deleted).
 *
 * @param listener - Called after each change
 * @returns A function that unsubscribes
 */
export function onConnectionsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tells the subscribers that connections changed (from the WebSocket event). */
export function notifyConnectionsChanged(): void {
  for (const listener of listeners) listener();
}
