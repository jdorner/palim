/**
 * The expression language of form rules (`rules`, `checks`, `visible` of
 * blocks): a small, read-only subset of the template expressions.
 *
 * An expression is parsed with `subscript` and then checked against a positive
 * list: literals, the names `data`, `row` and `outcome`, field access with `.`
 * and `[]`, comparisons, `&&`, `||`, `!`, `??`, arithmetic (`+ - * / %`), `?:`,
 * lists, and calls of the template functions by their name. Anything else, such
 * as an assignment (`=`), an arrow function (`=>`), or a method call
 * (`list.map(...)`), is refused when the form is saved.
 *
 * Expressions are evaluated by the interpreter below, never by `subscript`, so
 * only what the check allows can run: a value is read only from its own
 * properties, and the only callable things are the template functions.
 * Reading a missing field yields `undefined` instead of failing, so
 * `data.address.city` is empty while there is no address.
 *
 * @module
 */

import { parse } from "subscript/justin";
import { TEMPLATE_FUNCTIONS } from "../templateFunctions";

/** Longest expression, in characters. */
export const MAX_EXPRESSION_LENGTH = 500;

/** A name an expression can read. */
export type ExpressionName = "data" | "row" | "outcome";

/** A node of the syntax tree `subscript` returns. */
type Node = unknown;

/** A checked expression, ready to evaluate. */
export interface Expression {
  /** The syntax tree. */
  node: Node;
  /** The form fields it reads (`data.<key>`). */
  fields: Set<string>;
  /** The columns of the current row it reads (`row.<key>`). */
  columns: Set<string>;
}

/** What an expression may read, and how it is checked. */
export interface ExpressionContext {
  /** The names it may use. */
  names: readonly ExpressionName[];
}

/** Values of the names, while an expression is evaluated. */
export interface ExpressionScope {
  /** The form data. */
  data: Record<string, unknown>;
  /** The current table row, in column rules. */
  row?: Record<string, unknown>;
  /** The id of the answer given, or null. */
  outcome?: string | null;
}

/** Comparison and arithmetic operators with two operands. */
const BINARY = new Set(["==", "!=", "===", "!==", "<", "<=", ">", ">=", "+", "-", "*", "/", "%"]);

/** Operators with short-circuit evaluation. */
const LOGICAL = new Set(["&&", "||", "??"]);

/** Explains an operator the language does not have, naming what to write instead. */
function operatorHint(operator: string): string {
  if (operator === "=") return '"=" assigns a value; use "==" to compare';
  if (operator === "=>")
    return "functions cannot be defined here; use the built-in functions, e.g. sum(data.rows, 'amount')";
  if (operator === ";") return "an expression is a single value; combine conditions with && or ||";
  if (/^[+\-*/%&|^]?=$|^\*\*=$|^(\+\+|--)$/.test(operator) || operator === "delete") {
    return `"${operator}" changes a value, but rules can only read values`;
  }
  if (operator === "`") return "template literals are not supported; join texts with +";
  if (operator === "{}") return "objects cannot be written here";
  return `"${operator}" is not supported; use comparisons, && || !, + - * / %, ? :, lists, and built-in functions`;
}

/** Whether a name is a template function. */
const isFunctionName = (name: string) => Object.hasOwn(TEMPLATE_FUNCTIONS, name);

/** The key of a member access: a name after `.`, or a literal. */
function literalKey(node: Node): string | number | null {
  if (typeof node === "string") return node;
  if (Array.isArray(node) && node.length === 2 && node[0] == null) {
    const value = node[1];
    if (typeof value === "string" || typeof value === "number") return value;
  }
  return null;
}

/** The operands of a list: `[",", a, b]` for several, `null` for none, else the node itself. */
function listItems(node: Node): Node[] {
  if (node === null || node === undefined) return [];
  if (Array.isArray(node) && node[0] === ",") return node.slice(1);
  return [node];
}

/**
 * Parses and checks an expression.
 *
 * @param text - The expression as written
 * @param context - The names it may use
 * @returns The expression, or a message for the author (English, names the right notation)
 */
export function compileExpression(
  text: unknown,
  context: ExpressionContext,
): { ok: true; expression: Expression } | { ok: false; message: string } {
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, message: 'must be an expression such as "data.amount > 500"' };
  }
  if (text.length > MAX_EXPRESSION_LENGTH) {
    return { ok: false, message: `an expression has at most ${MAX_EXPRESSION_LENGTH} characters` };
  }
  if (text.includes("{{")) {
    return { ok: false, message: "rules are no templates: write data.<field> without {{ }}" };
  }
  let node: Node;
  try {
    node = parse(text);
  } catch (err) {
    const first = err instanceof Error ? err.message.split("\n")[0] : String(err);
    return { ok: false, message: `cannot be read (${first})` };
  }
  const fields = new Set<string>();
  const columns = new Set<string>();
  const names = new Set<string>(context.names);

  const fail = (message: string): never => {
    throw new ExpressionProblem(message);
  };

  /** Checks a node that yields a value; returns the operands to check next. */
  const check = (n: Node): Node[] => {
    if (typeof n === "string") {
      if (n === "data" || n === "row") fail(`use ${n}.<${n === "data" ? "field" : "column"}>, not ${n} alone`);
      if (n === "outcome") {
        if (!names.has("outcome")) fail('"outcome" is only known in "required" and in checks');
        return [];
      }
      if (isFunctionName(n)) fail(`${n} is a function; call it: ${n}(...)`);
      return fail(`unknown name "${n}"; use ${[...names].map((x) => (x === "outcome" ? x : `${x}.<key>`)).join(", ")}`);
    }
    if (!Array.isArray(n)) return fail("cannot be read");
    const [operator, ...operands] = n;
    // `[]` is undefined, `[, value]` a literal.
    if (n.length === 0 || operator == null) return [];
    if (typeof operator !== "string") return fail("cannot be read");

    const member = operator === "." || operator === "?.";
    if (member || ((operator === "[]" || operator === "?.[]") && operands.length === 2)) {
      const [target, key] = operands;
      if (target === "data" || target === "row") {
        const name = literalKey(key);
        if (name === null) fail(`name the ${target === "data" ? "field" : "column"}: ${target}.<key>`);
        if (target === "row" && !names.has("row")) fail('"row" is only known in rules of table columns');
        if (target === "data" && !names.has("data")) fail('"data" is not known here');
        (target === "data" ? fields : columns).add(String(name));
        return [];
      }
      if (member && literalKey(key) === null) fail("cannot be read");
      return member ? [target] : [target, key];
    }
    if (operator === "[]" && operands.length === 1) return listItems(operands[0]);
    if (operator === "()") {
      if (operands.length === 1) return operands; // parentheses
      const [callee, args] = operands;
      if (typeof callee !== "string" || !isFunctionName(callee)) {
        const what = typeof callee === "string" ? `"${callee}" is no function` : "methods cannot be called";
        fail(`${what}; call a built-in function by its name, e.g. sum(data.rows, 'amount')`);
      }
      return listItems(args);
    }
    if (operator === "!" && operands.length === 1) return operands;
    if ((operator === "-" || operator === "+") && operands.length === 1) return operands;
    if ((BINARY.has(operator) || LOGICAL.has(operator)) && operands.length === 2) return operands;
    if (operator === "?" && operands.length === 3) return operands;
    if (operator === ",") return fail("a list of values needs brackets: [a, b]");
    return fail(operatorHint(operator));
  };
  const visit = (n: Node) => {
    for (const operand of check(n)) visit(operand);
  };

  try {
    visit(node);
  } catch (err) {
    if (err instanceof ExpressionProblem) return { ok: false, message: err.message };
    throw err;
  }
  return { ok: true, expression: { node, fields, columns } };
}

/** A refused expression, while it is checked. */
class ExpressionProblem extends Error {}

/** Reads an own property of a value; anything else is undefined. */
function read(target: unknown, key: unknown): unknown {
  if (typeof key !== "string" && typeof key !== "number") return undefined;
  if (typeof target === "string")
    return Object.hasOwn(target as unknown as object, key) ? target[key as number] : undefined;
  if (typeof target !== "object" || target === null) return undefined;
  return Object.hasOwn(target, key) ? (target as Record<string | number, unknown>)[key] : undefined;
}

/** Compares like `===`, except that null and undefined (an empty field) are equal. */
function same(a: unknown, b: unknown): boolean {
  return a === b || ((a === null || a === undefined) && (b === null || b === undefined));
}

/** Evaluates a checked node. */
function run(n: Node, scope: ExpressionScope): unknown {
  if (typeof n === "string") return n === "outcome" ? (scope.outcome ?? null) : undefined;
  if (!Array.isArray(n) || n.length === 0) return undefined;
  const [operator, ...operands] = n;
  if (operator == null) return operands[0];
  switch (operator) {
    case ".":
    case "?.":
    case "?.[]":
    case "[]": {
      if (operator === "[]" && operands.length === 1) return listItems(operands[0]).map((item) => run(item, scope));
      const [target, key] = operands;
      const base = target === "data" ? scope.data : target === "row" ? scope.row : run(target, scope);
      const name =
        operator === "." || operator === "?." || target === "data" || target === "row"
          ? literalKey(key)
          : run(key, scope);
      return read(base, name);
    }
    case "()": {
      if (operands.length === 1) return run(operands[0], scope);
      const fn = TEMPLATE_FUNCTIONS[operands[0] as string]!;
      return fn(...listItems(operands[1]).map((arg) => run(arg, scope)));
    }
    case "!":
      return !run(operands[0], scope);
    case "&&":
      return run(operands[0], scope) && run(operands[1], scope);
    case "||":
      return run(operands[0], scope) || run(operands[1], scope);
    case "??":
      return run(operands[0], scope) ?? run(operands[1], scope);
    case "?":
      return run(operands[0], scope) ? run(operands[1], scope) : run(operands[2], scope);
  }
  if (operands.length === 1) {
    const value = run(operands[0], scope) as number;
    return operator === "-" ? -value : +value;
  }
  // Operands are data, never objects with methods, so these cannot call anything.
  const a = run(operands[0], scope) as number;
  const b = run(operands[1], scope) as number;
  switch (operator) {
    case "==":
    case "===":
      return same(a, b);
    case "!=":
    case "!==":
      return !same(a, b);
    case "<":
      return a < b;
    case "<=":
      return a <= b;
    case ">":
      return a > b;
    case ">=":
      return a >= b;
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      return a / b;
    case "%":
      return a % b;
  }
  return undefined;
}

/**
 * Evaluates a checked expression. `==` compares strictly, but an empty field
 * (`null`) equals `undefined`.
 *
 * @param expression - The expression, from {@link compileExpression}
 * @param scope - The values of the names
 * @returns The value, or `{ ok: false }` when evaluation failed
 */
export function evaluateExpression(
  expression: Expression,
  scope: ExpressionScope,
): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: run(expression.node, scope) };
  } catch {
    return { ok: false };
  }
}
