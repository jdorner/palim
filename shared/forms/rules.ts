/**
 * Rules of a form: which fields are shown (`visible`), which are required
 * (`required`), which are computed (`value`), and checks across fields
 * (`checks`). Blocks of the layout may have `visible` too; hiding a group hides
 * its fields.
 *
 * The server and every client evaluate rules with {@link formState}, so the
 * person sees what the server will decide. A hidden field's value is neither
 * submitted nor checked; a computed field's value is always computed, never
 * taken from the answer.
 *
 * @module
 */

import { compileExpression, type Expression, type ExpressionName, evaluateExpression } from "./expression";
import { columnFields, formFields, isRecord } from "./fields";
import { isFileField } from "./files";
import { type LayoutItem, placedKey } from "./layout";
import { isLockedColumn } from "./locked";
import type { FormField, FormProblem, FormSpec } from "./types";

/** Most expressions of a form: rules, checks, and `visible` of blocks together. */
export const MAX_FORM_RULES = 100;

/** The rules of a field or column. */
export interface FieldRules {
  /** Shown only while this is true. Not for columns. */
  visible?: string;
  /** Required (in addition to the schema) while this is true. */
  required?: string;
  /** The value, computed; the field cannot be edited. */
  value?: string;
}

/** A check across fields. */
export interface FormCheck {
  /** Must be true, or the answer is refused. */
  assert: string;
  /** Shown when the check fails. */
  message: string;
  /** The fields the message is shown at (default: the whole form). */
  fields?: string[];
}

/** Rule names and what each may read. */
const RULE_NAMES: Record<keyof FieldRules, readonly ExpressionName[]> = {
  visible: ["data"],
  required: ["data", "outcome"],
  value: ["data"],
};

/** The key of a column's rules: `<table>[].<column>`. */
const COLUMN_RULE_KEY = /^(.+)\[\]\.(.+)$/;

/** Blocks that may have `visible`. */
export const VISIBLE_BLOCK_TYPES = ["group", "markdown", "notice", "files", "table"] as const;

/** The compiled rules of a field or column. */
interface CompiledRules {
  visible?: Expression;
  required?: Expression;
  value?: Expression;
}

/** The compiled rules of a form. */
interface CompiledForm {
  /** Fields in evaluation order: every field after the fields its value and visibility depend on. */
  order: FormField[];
  /** Rules by field key. */
  fields: Map<string, CompiledRules>;
  /** Of each table: column rules, and the columns in evaluation order. */
  tables: Map<string, { order: FormField[]; columns: Map<string, CompiledRules> }>;
  /** `visible` of the blocks that enclose each field. */
  enclosing: Map<string, Expression[]>;
  /** `visible` of the blocks, by its text. */
  blocks: Map<string, Expression>;
  /** The checks. */
  checks: { assert: Expression; message: string; fields: string[] }[];
  /** Mistakes, for {@link checkRules}. */
  problems: FormProblem[];
}

/** Puts a list of nodes in dependency order, or names a cycle. */
function sortByDependencies<T extends { key: string }>(
  nodes: T[],
  dependencies: (node: T) => Iterable<string>,
): { order: T[]; cycle: string[] | null } {
  const byKey = new Map(nodes.map((n) => [n.key, n]));
  const state = new Map<string, "visiting" | "done">();
  const order: T[] = [];
  let cycle: string[] | null = null;
  const visit = (node: T, path: string[]) => {
    const seen = state.get(node.key);
    if (seen === "done") return;
    if (seen === "visiting") {
      cycle ??= [...path.slice(path.indexOf(node.key)), node.key];
      return;
    }
    state.set(node.key, "visiting");
    for (const key of dependencies(node)) {
      const next = byKey.get(key);
      if (next) visit(next, [...path, node.key]);
    }
    state.set(node.key, "done");
    order.push(node);
  };
  for (const node of nodes) visit(node, []);
  return { order, cycle };
}

const compiled = new WeakMap<FormSpec, CompiledForm>();

/** Compiles the rules of a form once; the result is kept as long as the form object lives. */
function compile(form: FormSpec): CompiledForm {
  const cached = compiled.get(form);
  if (cached) return cached;
  const result = compileForm(form);
  compiled.set(form, result);
  return result;
}

/** Compiles the rules of a form, collecting the mistakes. */
function compileForm(form: FormSpec): CompiledForm {
  const problems: FormProblem[] = [];
  const report = (path: string, message: string) => void problems.push({ path, message });
  const fields = formFields(form);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  let count = 0;

  /** Compiles one expression; fields and columns it reads must exist. */
  const expression = (
    text: unknown,
    path: string,
    names: readonly ExpressionName[],
    table: FormField | null,
  ): Expression | undefined => {
    count++;
    const result = compileExpression(text, { names });
    if (!result.ok) {
      report(path, result.message);
      return undefined;
    }
    for (const key of result.expression.fields) {
      if (!byKey.has(key)) report(path, `data.${key}: "${key}" is not a field of the form`);
    }
    if (table) {
      const columns = columnFields(table);
      for (const key of result.expression.columns) {
        if (!columns.some((c) => c.key === key)) report(path, `row.${key}: "${key}" is not a column of "${table.key}"`);
      }
    }
    return result.expression;
  };

  /** Compiles the rules of a field or column. */
  const ruleSet = (value: unknown, path: string, field: FormField, table: FormField | null): CompiledRules => {
    const out: CompiledRules = {};
    if (!isRecord(value)) {
      report(path, 'must be an object such as { visible: "data.amount > 500" }');
      return out;
    }
    for (const [name, text] of Object.entries(value)) {
      if (!Object.hasOwn(RULE_NAMES, name)) {
        report(`${path}.${name}`, "unknown rule; a field has visible, required, and value");
        continue;
      }
      const rule = name as keyof FieldRules;
      if (table && rule === "visible") {
        report(
          `${path}.visible`,
          'a column cannot be shown by a rule; to always hide it, set "hidden": true in its schema',
        );
        continue;
      }
      if (rule === "value" && (isFileField(field) || field.kind === "table" || field.kind === "unsupported")) {
        report(`${path}.value`, "only a field with a single value or a multiple choice can be computed");
        continue;
      }
      const names = table ? [...RULE_NAMES[rule], "row" as const] : RULE_NAMES[rule];
      out[rule] = expression(text, `${path}.${rule}`, names, table);
    }
    return out;
  };

  const fieldRules = new Map<string, CompiledRules>();
  const columnRules = new Map<string, Map<string, CompiledRules>>();
  if (form.rules !== undefined && !isRecord(form.rules)) {
    report("rules", 'must be an object with rules per field, e.g. { amount: { visible: "data.paid" } }');
  }
  for (const [key, value] of Object.entries(isRecord(form.rules) ? form.rules : {})) {
    const path = `rules.${key}`;
    const column = COLUMN_RULE_KEY.exec(key);
    if (column) {
      const table = byKey.get(column[1]!);
      const field = table && columnFields(table).find((c) => c.key === column[2]);
      if (table?.kind !== "table") report(path, `"${column[1]}" is not a table field of the form`);
      else if (!field) report(path, `"${column[2]}" is not a column of "${table.key}"`);
      else {
        if (isLockedColumn(field)) {
          report(path, "a hidden or read-only column holds its prefilled value, so it cannot have rules");
        }
        const columns = columnRules.get(table.key) ?? new Map<string, CompiledRules>();
        columns.set(field.key, ruleSet(value, path, field, table));
        columnRules.set(table.key, columns);
      }
      continue;
    }
    const field = byKey.get(key);
    if (!field) report(path, `"${key}" is not a field of the form; a column is written "<table>[].<column>"`);
    else fieldRules.set(key, ruleSet(value, path, field, null));
  }

  // Blocks: their `visible`, and which fields each encloses.
  const blocks = new Map<string, Expression>();
  const enclosing = new Map<string, Expression[]>();
  const walk = (items: unknown, path: string, outer: Expression[]) => {
    if (!Array.isArray(items)) return;
    for (const [i, item] of items.entries()) {
      const at = `${path}[${i}]`;
      const key = placedKey(item);
      if (key !== null) {
        if (outer.length > 0) enclosing.set(key, outer);
        continue;
      }
      if (!isRecord(item)) continue;
      let inner = outer;
      // `visible` on other blocks is reported by `checkForm`.
      if (item.visible !== undefined && (VISIBLE_BLOCK_TYPES as readonly unknown[]).includes(item.type)) {
        const visible = expression(item.visible, `${at}.visible`, ["data"], null);
        if (visible) {
          blocks.set(item.visible as string, visible);
          inner = [...outer, visible];
        }
      }
      if (item.type === "group") walk(item.items, `${at}.items`, inner);
      if (item.type === "columns" && Array.isArray(item.items)) {
        for (const [c, column] of item.items.entries()) walk(column, `${at}.items[${c}]`, inner);
      }
    }
  };
  walk(form.layout, "layout", []);

  // Checks.
  const checks: CompiledForm["checks"] = [];
  if (form.checks !== undefined && !Array.isArray(form.checks)) {
    report("checks", 'must be a list such as [{ assert: "data.from <= data.to", message: "...", fields: ["to"] }]');
  }
  for (const [i, check] of (Array.isArray(form.checks) ? form.checks : []).entries()) {
    const path = `checks[${i}]`;
    if (!isRecord(check)) {
      report(path, "must be an object { assert, message, fields? }");
      continue;
    }
    for (const key of Object.keys(check)) {
      if (!["assert", "message", "fields"].includes(key))
        report(`${path}.${key}`, "unknown; a check has assert, message, fields");
    }
    const assert = expression(check.assert, `${path}.assert`, ["data", "outcome"], null);
    const message = typeof check.message === "string" ? check.message.trim() : "";
    if (!message) report(`${path}.message`, "must be a non-empty text, shown when the check fails");
    const targets = check.fields === undefined ? [] : check.fields;
    if (!Array.isArray(targets) || !targets.every((k) => typeof k === "string" && byKey.has(k))) {
      report(`${path}.fields`, "must be a list of field keys");
    }
    if (assert && message) {
      checks.push({ assert, message, fields: Array.isArray(targets) ? targets.filter((k) => byKey.has(k)) : [] });
    }
  }
  if (count > MAX_FORM_RULES)
    report("rules", `a form has at most ${MAX_FORM_RULES} rules and checks, this one has ${count}`);

  // Order: a field after the fields its value and visibility read. A table after
  // the fields its computed columns read.
  const tables: CompiledForm["tables"] = new Map();
  for (const table of fields.filter((f) => f.kind === "table")) {
    const columns = columnRules.get(table.key) ?? new Map<string, CompiledRules>();
    const { order, cycle } = sortByDependencies(columnFields(table), (c) => columns.get(c.key)?.value?.columns ?? []);
    if (cycle) report(`rules.${table.key}[].${cycle[0]}`, `the computed columns read each other: ${cycle.join(" → ")}`);
    tables.set(table.key, { order, columns });
  }
  const dependencies = (field: FormField): string[] => {
    const rules = fieldRules.get(field.key);
    const keys = [...(rules?.visible?.fields ?? []), ...(rules?.value?.fields ?? [])];
    for (const visible of enclosing.get(field.key) ?? []) keys.push(...visible.fields);
    for (const column of tables.get(field.key)?.columns.values() ?? []) keys.push(...(column.value?.fields ?? []));
    return keys;
  };
  const { order, cycle } = sortByDependencies(fields, dependencies);
  if (cycle) {
    report(`rules.${cycle[0]}`, `these fields' value or visibility depend on each other: ${cycle.join(" → ")}`);
  }

  return { order, fields: fieldRules, tables, enclosing, blocks, checks, problems };
}

/**
 * Checks the rules, checks, and `visible` of blocks of a form when it is saved.
 *
 * @param form - The form
 * @returns The mistakes (dot paths with messages)
 */
export function checkRules(form: FormSpec): FormProblem[] {
  return compileForm(form).problems;
}

/** What the rules decide for the columns of a table. */
export interface TableState {
  /** Keys of computed columns. */
  computed: Set<string>;
  /** Per row: keys of the columns a rule makes required. */
  required: Set<string>[];
}

/** What the rules decide for an answer. */
export interface FormState {
  /**
   * The data the rules were evaluated on: computed fields and columns hold
   * their values, hidden fields are gone. Not yet checked or cleaned.
   */
  data: Record<string, unknown>;
  /** Keys of hidden fields. */
  hidden: Set<string>;
  /** Keys of computed fields. */
  computed: Set<string>;
  /** Keys of fields a `required` rule makes required now. */
  required: Set<string>;
  /** What the rules decide for the columns of each table. */
  tables: Map<string, TableState>;
  /** Whether a block of the layout is shown. */
  blockVisible: (block: LayoutItem) => boolean;
}

/** Whether a condition holds; `fallback` when it cannot be evaluated. */
function holds(expression: Expression | undefined, scope: Parameters<typeof evaluateExpression>[1], fallback: boolean) {
  if (!expression) return fallback;
  const result = evaluateExpression(expression, scope);
  return result.ok ? Boolean(result.value) : fallback;
}

/**
 * Turns a computed value into a value of its field. A value that does not fit
 * (a text in a number field, `NaN`) leaves the field empty.
 */
function fitComputed(field: FormField, value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  switch (field.kind) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : undefined;
    case "integer":
      return typeof value === "number" && Number.isInteger(value) ? value : undefined;
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "select":
      return field.options.some((o) => o.value === value) ? value : undefined;
    case "multiselect":
      return Array.isArray(value) ? value.filter((v) => field.options.some((o) => o.value === v)) : undefined;
    default:
      if (typeof value === "number") return Number.isFinite(value) ? String(value) : undefined;
      return typeof value === "string" || typeof value === "boolean" ? String(value) : undefined;
  }
}

/**
 * Evaluates the rules of a form for an answer, in dependency order: hidden
 * fields are removed, then computed values are set. A rule that cannot be
 * evaluated leaves the field shown, its value empty, and its requirement as in
 * the schema; so in doubt, the person is asked rather than an answer waved
 * through.
 *
 * @param form - The form
 * @param input - The answer (as submitted, or as collected in a client)
 * @param outcome - The id of the answer given, for `required` rules (null: none yet)
 * @returns What the rules decide
 */
export function formState(form: FormSpec, input: Record<string, unknown>, outcome: string | null = null): FormState {
  const rules = compile(form);
  const data: Record<string, unknown> = {};
  const hidden = new Set<string>();
  const computed = new Set<string>();
  const tables: FormState["tables"] = new Map();

  for (const field of rules.order) {
    const own = rules.fields.get(field.key);
    const shown =
      (rules.enclosing.get(field.key) ?? []).every((v) => holds(v, { data }, true)) &&
      holds(own?.visible, { data }, true);
    if (!shown) {
      hidden.add(field.key);
      continue;
    }
    if (own?.value) {
      computed.add(field.key);
      const result = evaluateExpression(own.value, { data });
      const value = result.ok ? fitComputed(field, result.value) : undefined;
      if (value !== undefined) data[field.key] = value;
      continue;
    }
    if (!Object.hasOwn(input, field.key)) continue;
    const value = input[field.key];
    const table = rules.tables.get(field.key);
    if (!table || !Array.isArray(value)) {
      data[field.key] = value;
      continue;
    }
    // Computed columns, row by row; the other cells as submitted.
    const columns = new Set([...table.columns].filter(([, r]) => r.value).map(([key]) => key));
    data[field.key] = value.map((row) => {
      if (!isRecord(row) || columns.size === 0) return row;
      const cells: Record<string, unknown> = {};
      for (const [key, cell] of Object.entries(row)) if (!columns.has(key)) cells[key] = cell;
      for (const column of table.order) {
        const rule = table.columns.get(column.key)?.value;
        if (!rule) continue;
        const result = evaluateExpression(rule, { data, row: cells });
        const fitted = result.ok ? fitComputed(column, result.value) : undefined;
        if (fitted === undefined) delete cells[column.key];
        else cells[column.key] = fitted;
      }
      return cells;
    });
    tables.set(field.key, { computed: columns, required: [] });
  }

  const required = new Set<string>();
  for (const [key, own] of rules.fields) {
    if (!hidden.has(key) && holds(own.required, { data, outcome }, false)) required.add(key);
  }
  for (const [key, table] of rules.tables) {
    const rows = Array.isArray(data[key]) ? (data[key] as unknown[]) : [];
    const state = tables.get(key) ?? { computed: new Set<string>(), required: [] };
    state.required = rows.map((row) => {
      const cells = new Set<string>();
      for (const [column, rule] of table.columns) {
        if (holds(rule.required, { data, row: isRecord(row) ? row : {}, outcome }, false)) cells.add(column);
      }
      return cells;
    });
    tables.set(key, state);
  }

  const blockVisible = (block: LayoutItem) => {
    const text = typeof block === "object" && "visible" in block ? block.visible : undefined;
    return typeof text !== "string" || holds(rules.blocks.get(text), { data }, true);
  };
  return { data, hidden, computed, required, tables, blockVisible };
}

/**
 * Evaluates the checks of a form on cleaned data.
 *
 * @param form - The form
 * @param data - The cleaned data (`evaluateForm`)
 * @param outcome - The id of the answer given (null: none)
 * @returns The failed checks: their message and the fields to show it at
 */
export function failedChecks(
  form: FormSpec,
  data: Record<string, unknown>,
  outcome: string | null = null,
): { message: string; fields: string[] }[] {
  return compile(form)
    .checks.filter((check) => !holds(check.assert, { data, outcome }, false))
    .map(({ message, fields }) => ({ message, fields }));
}
