/**
 * Resolves the value an `if` condition tests, shared by the engine and the
 * workflow design eval.
 *
 * @module
 */

import type { Condition } from "./condition";
import { resolveTemplates, type TemplateContext } from "./template";

/** What a condition's `ref` resolved to. */
export interface ConditionValue {
  /** The resolved text (lists and objects as JSON), or undefined when `ref` cannot be resolved. */
  text: string | undefined;
  /** The value to pass to `evaluateCondition`: the list itself for `contains`, else the text. */
  tested: unknown;
}

/**
 * Resolves a condition's `ref`. All operators compare text, except that
 * `contains` looks for an element when `ref` is a list.
 *
 * @param condition - The condition
 * @param ctx - The template context of the run
 * @returns The resolved text and the value to test
 */
export async function resolveConditionValue(condition: Condition, ctx: TemplateContext): Promise<ConditionValue> {
  const { resolved, warnings, list } = await resolveTemplates(condition.ref, ctx);
  if (list) return { text: resolved, tested: condition.contains === undefined ? resolved : list };
  const unresolvable = warnings.some((w) => w.includes("Unresolvable") || w.includes("Unknown step slug"));
  const text = unresolvable || resolved.includes("{{") ? undefined : resolved;
  return { text, tested: text };
}
