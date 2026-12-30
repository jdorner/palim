/**
 * Loads the existing consumers (workflows, installed extensions) that consumer
 * pattern inputs suggest and check typed patterns against.
 *
 * @module
 */

import type { KnownConsumers } from "$shared/consumers";
import { authFetch } from "../auth";

/**
 * Reads the names a list endpoint answers with.
 *
 * @param url - The endpoint, answering an array of names or of objects with `name`
 * @returns The names, or null when the list cannot be loaded (no permission,
 *   extension disabled, offline)
 */
async function fetchNames(url: string): Promise<string[] | null> {
  try {
    const res = await authFetch(url);
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (!Array.isArray(data)) return null;
    return data
      .map((entry) => (typeof entry === "string" ? entry : (entry as { name?: unknown } | null)?.name))
      .filter((name): name is string => typeof name === "string");
  } catch {
    return null;
  }
}

/**
 * Loads the existing workflows and installed extensions. Suggestions are a
 * help, not a requirement, so a failure only means fewer of them.
 *
 * @returns Their names, and whether both lists loaded (only then may a
 *   pattern be reported as pointing at nothing)
 */
export async function loadKnownConsumers(): Promise<{ known: KnownConsumers; complete: boolean }> {
  const [workflows, extensions] = await Promise.all([
    fetchNames("/ext/workflows/meta/names"),
    fetchNames("/api/extensions"),
  ]);
  return {
    known: { workflows: workflows ?? [], extensions: extensions ?? [] },
    complete: workflows !== null && extensions !== null,
  };
}
