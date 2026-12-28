/**
 * The loop variable of a step inside an iterator body, for its templates.
 *
 * @module
 */

import type { IterationState } from "./runKernel";
import type { TemplateContext } from "./template";

/**
 * Reads the element an iterator is at. Every template context of a run is
 * built with it, for queue jobs and for the steps the coordinator evaluates
 * itself: a context without it leaves `{{<alias>}}` unresolved in a loop.
 *
 * @param stepResults - The run's step results; an iterator's result is its iteration state
 * @param iteratorSlug - The iterator whose body holds the step, if any
 * @returns The iteration context, or undefined outside a loop
 */
export function iterationContextOf(
  stepResults: Readonly<Record<string, unknown>>,
  iteratorSlug: string | undefined,
): TemplateContext["iterationContext"] {
  if (iteratorSlug === undefined) return undefined;
  const state = stepResults[iteratorSlug] as Partial<IterationState> | undefined;
  if (!state || !Array.isArray(state.items)) return undefined;
  const cursor = state.cursor ?? 0;
  return { item: state.items[cursor], itemIndex: cursor, as: state.as ?? "item" };
}
