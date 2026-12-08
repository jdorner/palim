/**
 * Pure helpers for showing a workflow run value (a step result or a trigger
 * payload) in the operator UI: what kind of value it is, its text, size, and
 * a shortened form for display. Kept free of Svelte and browser APIs so the run
 * page and later views (e.g. a chat card for a run) share and test them.
 *
 * @module
 */

/** Characters of a value shown before "Show all". */
export const RUN_VALUE_DISPLAY_LIMIT = 20_000;

/** How a run value is shown. */
export type RunValueKind = "empty" | "text" | "json" | "scalar";

/** A run value prepared for display. */
export interface RunValueInfo {
  /** `empty` for null/undefined, `text` for strings, `json` for objects and arrays, `scalar` otherwise. */
  kind: RunValueKind;
  /** The full text: the string itself, pretty-printed JSON, or the scalar as text (`""` when empty). */
  text: string;
  /** Size of `text` in UTF-8 bytes. */
  bytes: number;
  /** Number of keys of an object. */
  fields?: number;
  /** Number of items of an array. */
  items?: number;
}

/**
 * Prepares a run value for display. Never throws: a value JSON cannot encode
 * (a cycle, a BigInt) is shown as its string form.
 *
 * @param value - The step result or trigger payload
 * @returns Its kind, full text, size and (for objects/arrays) count
 */
export function describeRunValue(value: unknown): RunValueInfo {
  if (value === null || value === undefined) return { kind: "empty", text: "", bytes: 0 };
  if (typeof value === "string") return { kind: "text", text: value, bytes: utf8Bytes(value) };
  if (typeof value === "object") {
    let text: string;
    try {
      text = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      text = String(value);
    }
    const info: RunValueInfo = { kind: "json", text, bytes: utf8Bytes(text) };
    if (Array.isArray(value)) info.items = value.length;
    else info.fields = Object.keys(value).length;
    return info;
  }
  const text = String(value);
  return { kind: "scalar", text, bytes: utf8Bytes(text) };
}

/**
 * Shortens a text to a display limit.
 *
 * @param text - The full text
 * @param limit - Maximum characters kept
 * @returns The kept text and whether anything was cut off
 */
export function truncateText(text: string, limit = RUN_VALUE_DISPLAY_LIMIT): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}

/**
 * Wraps text in a Markdown code fence that the text itself cannot close: the
 * fence is one backtick longer than the longest backtick run inside.
 *
 * @param text - The code
 * @param language - The fence's language (e.g. `json`)
 * @returns The fenced block
 */
export function fencedCode(text: string, language: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${text}\n${fence}`;
}

/** UTF-8 byte length of a string. */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
