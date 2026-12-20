/**
 * Safe expression evaluation for workflow templates.
 *
 * Wraps the `subscript` expression evaluator (justin preset) to evaluate a
 * single `{{...}}` expression against a restricted scope. This module owns the
 * sandbox: subscript's built-in access guard is known to be bypassable at the
 * pinned version (a bare `constructor` identifier climbs the prototype chain
 * and the member-call path skips the guard, allowing
 * `constructor.constructor("return process")()` to reach the host `process`).
 * We therefore do NOT rely on subscript's guard and enforce isolation ourselves
 * with three independent, defense-in-depth measures:
 *
 * 1. Null-prototype scope: the scope object is built with `Object.create(null)`
 *    and populated only with whitelisted namespaces and registered functions,
 *    so a bare `constructor`/`__proto__` lookup resolves to `undefined` rather
 *    than reaching `Object`/`Function`.
 * 2. Identifier/member denylist: expressions referencing a forbidden key
 *    (`constructor`, `prototype`, `__proto__`, or any `__*__` dunder) are
 *    rejected before evaluation and treated as unresolved.
 * 3. Guarded values (secret/env) are resolved by the caller BEFORE evaluation
 *    and are never placed in the scope, so they are unreachable here.
 */

import { bitwiseOperatorHint, findBitwiseOperator } from "@shared/templateExpression";
import { TEMPLATE_FUNCTIONS } from "@shared/templateFunctions";
import justin, { parse } from "subscript/justin";

/**
 * Keys that must never be reachable through an expression, as they enable
 * prototype-chain / constructor escapes. Matches subscript's own `unsafe()`
 * list plus generic dunder detection.
 */
const FORBIDDEN_KEY = /(^__.*__$)|(^(constructor|prototype|__proto__)$)/;

/**
 * Whether a single property key is forbidden (prototype-chain / constructor
 * escape vector). Shared with the dot-path traversal in `template.ts` so both
 * the evaluator and the plain-path resolver reject the same keys.
 *
 * @param key - The property key to check
 * @returns True when the key must not be accessed
 */
export function isForbiddenKey(key: string): boolean {
  return FORBIDDEN_KEY.test(key);
}

/**
 * Detects whether an expression string references any forbidden key as an
 * identifier or member. This is a conservative lexical check: it tokenizes
 * identifier-like words (including a leading `.` to catch member access) and
 * flags any that match {@link FORBIDDEN_KEY}. Because forbidden keys are never
 * legitimate in a workflow template, false positives are acceptable and safe
 * (the expression is simply left literal).
 *
 * @param expr - The raw expression text (without the surrounding braces)
 * @returns True when the expression references a forbidden key
 */
export function referencesForbiddenKey(expr: string): boolean {
  // Match bare identifiers and quoted/bracketed member keys.
  const idPattern = /[A-Za-z_$][A-Za-z0-9_$]*/g;
  for (let m = idPattern.exec(expr); m !== null; m = idPattern.exec(expr)) {
    if (FORBIDDEN_KEY.test(m[0])) return true;
  }
  // Also catch string-literal member keys like ["constructor"] or ['__proto__'].
  const strKeyPattern = /["'`]\s*(__.*?__|constructor|prototype)\s*["'`]/;
  return strKeyPattern.test(expr);
}

/**
 * Builds the null-prototype evaluation scope from a set of whitelisted,
 * non-sensitive namespace values plus the registered built-in functions.
 * Namespace values win over functions of the same name, so an iterator alias
 * such as `first` stays readable (the validator warns about such aliases).
 *
 * The returned object has no prototype, so property lookups for keys not
 * explicitly set (e.g. `constructor`, `toString`) resolve to `undefined`
 * instead of climbing to `Object.prototype`.
 *
 * @param namespaces - Whitelisted scope entries (e.g. trigger, steps, item)
 * @returns A prototype-less scope object safe to hand to the evaluator
 */
export function buildEvalScope(namespaces: Record<string, unknown>): Record<string, unknown> {
  const scope: Record<string, unknown> = Object.create(null);
  for (const [name, fn] of Object.entries(TEMPLATE_FUNCTIONS)) {
    scope[name] = fn;
  }
  for (const [key, value] of Object.entries(namespaces)) {
    scope[key] = value;
  }
  return scope;
}

/**
 * Finds the first operation in an expression's syntax tree that matches.
 *
 * @param expr - The expression body (without braces)
 * @param matches - Receives an operation's operator and its operands
 * @returns The operator of the first match, or null when there is none or the
 *   expression does not parse
 */
function findOperation(expr: string, matches: (operator: string, operands: unknown[]) => boolean): string | null {
  const search = (node: unknown): string | null => {
    // Names are strings; a literal is an array without an operator.
    if (!Array.isArray(node) || typeof node[0] !== "string") return null;
    const [operator, ...operands] = node;
    if (matches(operator, operands)) return operator;
    for (const operand of operands) {
      const found = search(operand);
      if (found) return found;
    }
    return null;
  };
  try {
    return search(parse(expr));
  } catch {
    return null;
  }
}

/** Operators that write to their operand instead of only reading it. */
const MUTATING_OPERATORS = new Set("= += -= *= /= %= **= |= &= ^= <<= >>= >>>= ||= &&= ??= ++ -- delete".split(" "));

/**
 * Finds an operator that changes a value (an assignment, `++`, `--`, or
 * `delete`). Templates may only read: `steps.a.result.status = "ok"`, easily
 * written by mistake for `==`, would overwrite the step result and evaluate to
 * the new value. Searches the syntax tree, so `=` inside a string is fine and
 * an assignment inside a template literal is found.
 *
 * @param expr - The expression body (without braces)
 * @returns The first such operator, or null when there is none or the
 *   expression does not parse
 */
export function findMutatingOperator(expr: string): string | null {
  return findOperation(expr, (operator) => MUTATING_OPERATORS.has(operator));
}

/** Call operators: `f()`, `f?.()`, and a tagged template. */
const CALL_OPERATORS = new Set(["()", "?.()", "``"]);

/**
 * Whether an expression calls anything other than a function by its name, such
 * as `list.sort()` or `list["push"](1)`. Such a method can change the data it
 * is called on, so the caller evaluates the expression on a copy. The built-in
 * functions (`sort(list)`) never change their arguments.
 *
 * @param expr - The expression body (without braces)
 * @returns True when the expression may call a method
 */
export function callsMethod(expr: string): boolean {
  return findOperation(expr, (op, [callee]) => CALL_OPERATORS.has(op) && typeof callee !== "string") !== null;
}

/**
 * Explains why an operator that changes a value is rejected.
 *
 * @param operator - The operator returned by {@link findMutatingOperator}
 * @returns A sentence for warnings and validation messages
 */
export function mutatingOperatorHint(operator: string): string {
  return operator === "="
    ? `"=" assigns a value, use "==" to compare. To store a value, use a set-variables step`
    : `"${operator}" changes a value, but templates can only read values. To store a value, use a set-variables step`;
}

/** Result of a safe expression evaluation. */
export interface EvalResult {
  /** True when the expression was evaluated to a value. */
  ok: boolean;
  /** The evaluated value (only meaningful when `ok` is true). */
  value?: unknown;
  /** A warning describing why evaluation failed (only when `ok` is false). */
  warning?: string;
}

/**
 * Safely evaluate a single template expression against the given namespaces.
 *
 * Enforces the sandbox: rejects forbidden-key references, evaluates against a
 * null-prototype scope, and never throws - a parse or runtime failure is
 * reported as `{ ok: false, warning }` so the caller can leave the expression
 * literal. Bitwise operators are rejected the same way (see
 * {@link findBitwiseOperator}), so a mistaken `list | join(", ")` stays
 * literal instead of silently evaluating to `0`. So are operators that change
 * a value (see {@link findMutatingOperator}).
 *
 * @param expr - The expression text (without surrounding braces)
 * @param namespaces - Whitelisted, non-sensitive scope values
 * @returns An {@link EvalResult}
 */
export function evaluateExpression(expr: string, namespaces: Record<string, unknown>): EvalResult {
  if (referencesForbiddenKey(expr)) {
    return { ok: false, warning: `Forbidden key reference in template expression: ${expr}` };
  }
  // Before the bitwise check, which would match the first half of "|=".
  const mutating = findMutatingOperator(expr);
  if (mutating) {
    return {
      ok: false,
      warning: `Unsupported operator in template expression "${expr}": ${mutatingOperatorHint(mutating)}`,
    };
  }
  const bitwise = findBitwiseOperator(expr);
  if (bitwise) {
    return {
      ok: false,
      warning: `Unsupported operator in template expression "${expr}": ${bitwiseOperatorHint(bitwise)}`,
    };
  }

  const scope = buildEvalScope(namespaces);

  try {
    const compiled = justin(expr);
    const value = compiled(scope);
    return { ok: true, value };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, warning: `Failed to evaluate template expression "${expr}": ${message}` };
  }
}
