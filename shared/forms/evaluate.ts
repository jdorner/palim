/**
 * Checks and cleans submitted form data. Runs on the server, which decides,
 * and in clients, which show the same errors before sending.
 *
 * @module
 */

import { columnFields, formFields, isRecord, pointer } from "./fields";
import { type FileRef, fileRules } from "./files";
import { prefill } from "./initial";
import { MAX_TABLE_ROWS, tableFieldOptions } from "./layout";
import { isLockedColumn, lockedCells } from "./locked";
import { type FormState, failedChecks, formState } from "./rules";
import type { FormError, FormErrorCode, FormField, FormResult, FormSpec, JsonSchema } from "./types";

/** Largest accepted answer, as JSON. */
export const MAX_FORM_DATA_KB = 256;

/** Longest text matched against a `pattern`, so a slow expression stays bounded. */
export const MAX_PATTERN_INPUT = 2000;

/** Longest accepted e-mail address (RFC 5321). */
const MAX_EMAIL_LENGTH = 254;

const EMAIL = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

/** Options of {@link evaluateForm}. */
export interface EvaluateFormOptions {
  /**
   * Whether the form must be filled in completely (default true). With false,
   * only the types of the values are checked, not required fields, limits, or
   * patterns: for answers such as "Reject" that do not need the form. Checks
   * and `required` rules do not apply either.
   */
  complete?: boolean;
  /** The id of the answer given, for `required` rules and checks (default: none). */
  outcome?: string | null;
}

/** What the rules decide about the fields being checked. */
interface Decided {
  /** Whether a field is hidden (its value is dropped, not checked). */
  hidden: (key: string) => boolean;
  /** Whether a rule makes a field required. */
  required: (key: string) => boolean;
  /** The decisions for the cells of a table row. */
  row: (table: string, index: number) => Decided;
  /** The locked cells of each submitted row of a table (see `lockedCells`). */
  locked: (table: FormField, rows: unknown[]) => ReturnType<typeof lockedCells>;
}

/** Nothing decided: no field hidden, nothing required beyond the schema. */
const UNDECIDED: Decided = { hidden: () => false, required: () => false, row: () => UNDECIDED, locked: () => null };

/** The decisions of the rules, as {@link evaluateFields} uses them. */
function decided(form: FormSpec, state: FormState): Decided {
  return {
    hidden: (key) => state.hidden.has(key),
    required: (key) => state.required.has(key),
    row: (table, index) => {
      const cells = state.tables.get(table)?.required[index];
      return cells ? { ...UNDECIDED, required: (key) => cells.has(key) } : UNDECIDED;
    },
    locked: (table, rows) => {
      if (!columnFields(table).some(isLockedColumn)) return null;
      return lockedCells(
        table,
        rows,
        prefill(form).values[table.key],
        tableFieldOptions(form.layout, table.key).addRows,
      );
    },
  };
}

/** Whether a value counts as not filled in. */
function isEmpty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

/** Whether a text is an existing calendar day (`YYYY-MM-DD`). */
function isDate(text: string): boolean {
  const match = DATE.exec(text);
  if (!match) return false;
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

/** Whether a text is a date and time with a time zone offset. */
function isDateTime(text: string): boolean {
  const match = DATE_TIME.exec(text);
  return match !== null && isDate(match[1]!);
}

/** Whether a text is an absolute http(s) address. */
function isWebAddress(text: string): boolean {
  if (/\s/.test(text)) return false;
  try {
    return ["http:", "https:"].includes(new URL(text).protocol);
  } catch {
    return false;
  }
}

/** Whether a number is a multiple of a step, allowing for binary rounding (0.3 is a multiple of 0.1). */
function isMultipleOf(value: number, step: number): boolean {
  const quotient = value / step;
  return Math.abs(quotient - Math.round(quotient)) <= 1e-9 * Math.max(1, Math.abs(quotient));
}

/** Matches a text against a schema pattern; a malformed pattern (reported by `checkForm`) accepts everything. */
function matchesPattern(text: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(text);
  } catch {
    return true;
  }
}

/** A refused value without its path. */
type Issue = Omit<FormError, "path">;

/** Compares a size with the limit a keyword sets; the first violated keyword is returned. */
function checkLimits(
  schema: JsonSchema,
  size: number,
  limits: [keyword: FormErrorCode, violated: (size: number, limit: number) => boolean][],
): Issue | null {
  for (const [keyword, violated] of limits) {
    const limit = schema[keyword];
    if (typeof limit === "number" && violated(size, limit)) return { code: keyword, params: { limit } };
  }
  return null;
}

const below = (size: number, limit: number) => size < limit;
const above = (size: number, limit: number) => size > limit;

/** Checks a text value. */
function checkText(field: FormField, value: unknown, complete: boolean): Issue | null {
  if (typeof value !== "string") return { code: "type" };
  // Steps compute with dates, so their form is part of the type.
  if (field.kind === "date" && !isDate(value)) return { code: "format", params: { format: "date" } };
  if (field.kind === "datetime" && !isDateTime(value)) return { code: "format", params: { format: "date-time" } };
  if (!complete) return null;
  if (field.kind === "email" && (value.length > MAX_EMAIL_LENGTH || !EMAIL.test(value))) {
    return { code: "format", params: { format: "email" } };
  }
  if (field.kind === "url" && !isWebAddress(value)) return { code: "format", params: { format: "uri" } };
  const issue = checkLimits(field.schema, value.length, [
    ["minLength", below],
    ["maxLength", above],
  ]);
  if (issue) return issue;
  const { pattern } = field.schema;
  if (typeof pattern === "string") {
    if (value.length > MAX_PATTERN_INPUT) return { code: "maxLength", params: { limit: MAX_PATTERN_INPUT } };
    if (!matchesPattern(value, pattern)) return { code: "pattern" };
  }
  return null;
}

/** Checks a number value. */
function checkNumber(field: FormField, value: unknown, complete: boolean): Issue | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return { code: "type" };
  if (field.kind === "integer" && !Number.isInteger(value)) return { code: "type" };
  if (!complete) return null;
  return checkLimits(field.schema, value, [
    ["minimum", below],
    ["maximum", above],
    ["exclusiveMinimum", (n, limit) => n <= limit],
    ["exclusiveMaximum", (n, limit) => n >= limit],
    ["multipleOf", (n, step) => step > 0 && !isMultipleOf(n, step)],
  ]);
}

/** Checks the values of a multiple choice. */
function checkChoices(field: FormField, value: unknown, complete: boolean): Issue | null {
  if (!Array.isArray(value)) return { code: "type" };
  if (!value.every((v) => field.options.some((o) => o.value === v))) return { code: "option" };
  if (!complete) return null;
  return checkLimits(field.schema, new Set(value).size, [
    ["minItems", below],
    ["maxItems", above],
  ]);
}

/** Whether a value refers to an upload. */
function isFileRef(value: unknown): value is FileRef {
  return isRecord(value) && typeof value.id === "string" && value.id !== "";
}

/** Checks the file references of a field. Whether the uploads exist is for the server to decide. */
function checkFiles(field: FormField, value: unknown, complete: boolean): Issue | null {
  if (field.kind === "file") return isFileRef(value) ? null : { code: "type" };
  if (!Array.isArray(value) || !value.every(isFileRef)) return { code: "type" };
  const count = new Set(value.map((ref) => ref.id)).size;
  // The upper limit protects the server, so it also holds for incomplete answers.
  const { maxFiles } = fileRules(field);
  if (count > maxFiles) return { code: "maxItems", params: { limit: maxFiles } };
  return complete ? checkLimits(field.schema, count, [["minItems", below]]) : null;
}

/** Checks a filled-in value against its field. */
function checkValue(field: FormField, value: unknown, complete: boolean): Issue | null {
  switch (field.kind) {
    case "number":
    case "integer":
      return checkNumber(field, value, complete);
    case "boolean":
      return typeof value === "boolean" ? null : { code: "type" };
    case "select":
      return field.options.some((o) => o.value === value) ? null : { code: "option" };
    case "multiselect":
      return checkChoices(field, value, complete);
    case "file":
    case "files":
      return checkFiles(field, value, complete);
    default:
      return checkText(field, value, complete);
  }
}

/** Whether an empty field of a kind yields a list. */
const isListKind = (field: FormField) =>
  field.kind === "multiselect" || field.kind === "files" || field.kind === "table";

/**
 * Checks the rows of a table field and cleans them. Every cell is checked like
 * a field of its own, so a refused cell has its own path (`/rows/0/amount`).
 */
function evaluateTable(
  field: FormField,
  value: unknown,
  complete: boolean,
  path: string,
  errors: FormError[],
  rules: Decided,
): unknown[] {
  if (!Array.isArray(value)) {
    errors.push({ path, code: "type" });
    return [];
  }
  // The upper limit protects the server, so it also holds for incomplete answers.
  const max = Math.min(
    typeof field.schema.maxItems === "number" ? field.schema.maxItems : MAX_TABLE_ROWS,
    MAX_TABLE_ROWS,
  );
  if (value.length > max) {
    errors.push({ path, code: "maxItems", params: { limit: max } });
    return [];
  }
  if (complete) {
    const issue = checkLimits(field.schema, value.length, [["minItems", below]]);
    if (issue) errors.push({ path, ...issue });
  }
  const columns = columnFields(field);
  const locked = rules.locked(field, value);
  return value.map((row, r) => {
    const at = `${path}${pointer(r)}`;
    if (!isRecord(row)) {
      errors.push({ path: at, code: "type" });
      return {};
    }
    if (!locked) return evaluateFields(columns, row, complete, at, errors, rules.row(field.key, r));
    const cells = locked[r];
    if (!cells) errors.push({ path: at, code: "locked" });
    const open = Object.entries(row).filter(([key]) => !columns.some((c) => c.key === key && isLockedColumn(c)));
    return evaluateFields(
      columns,
      { ...Object.fromEntries(open), ...cells },
      complete,
      at,
      errors,
      rules.row(field.key, r),
    );
  });
}

/**
 * Checks the values of some fields and cleans them, adding refused values to
 * `errors` with their paths below `prefix`.
 */
function evaluateFields(
  fields: FormField[],
  input: Record<string, unknown>,
  complete: boolean,
  prefix: string,
  errors: FormError[],
  rules: Decided = UNDECIDED,
): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const path = `${prefix}${pointer(field.key)}`;
    const submitted = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    const value = field.kind === "unsupported" ? field.schema.default : submitted;
    if (rules.hidden(field.key) || isEmpty(value)) {
      data[field.key] = isListKind(field) ? [] : null;
      const required = field.required || rules.required(field.key);
      if (complete && required && !rules.hidden(field.key)) errors.push({ path, code: "required" });
      continue;
    }
    if (field.kind === "table") {
      data[field.key] = evaluateTable(field, value, complete, path, errors, rules);
      continue;
    }
    const issue = field.kind === "unsupported" ? null : checkValue(field, value, complete);
    if (issue) errors.push({ path, ...issue });
    data[field.key] = cleanValue(field, value);
  }
  return data;
}

/** Removes duplicates and, from file references, everything but the id. */
function cleanValue(field: FormField, value: unknown): unknown {
  if (field.kind === "multiselect" && Array.isArray(value)) return [...new Set(value)];
  if (field.kind === "file" && isFileRef(value)) return { id: value.id };
  if (field.kind === "files" && Array.isArray(value)) {
    return [...new Set(value.filter(isFileRef).map((ref) => ref.id))].map((id) => ({ id }));
  }
  return value;
}

/**
 * Checks and cleans submitted data.
 *
 * Unknown keys are dropped and empty fields become `null` (`[]` for a multiple
 * choice, a list of files, and a table), so the result always has exactly the
 * declared fields; the rows of a table likewise have exactly its columns. A
 * refused cell has the path of its row and column (`/bookings/0/amount`). A field of an
 * unsupported type cannot be filled in: it yields its schema `default`,
 * whatever was submitted.
 *
 * Hidden and read-only columns of a table keep their prefilled cells: a row
 * with others is refused with the code `locked`, also when the form need not be
 * complete (see `locked.ts`).
 *
 * The rules of the form apply first (see `formState`): a hidden field is empty
 * and not checked, a computed field holds its computed value whatever was
 * submitted, and `required` rules add required fields. When the form must be
 * complete, its checks then run on the cleaned data; a failed check is an
 * error with code `check` at each of its fields (or at "" without fields).
 *
 * @param form - The form
 * @param input - The submitted data
 * @param options - Whether the form must be complete, and the answer given
 * @returns The cleaned data and the refused values
 */
export function evaluateForm(form: FormSpec, input: unknown, options: EvaluateFormOptions = {}): FormResult {
  const complete = options.complete ?? true;
  const outcome = options.outcome ?? null;
  const errors: FormError[] = [];
  if (!isRecord(input)) return { valid: false, data: {}, errors: [{ path: "", code: "type" }] };

  const state = formState(form, input, outcome);
  const data = evaluateFields(formFields(form), state.data, complete, "", errors, decided(form, state));
  if (complete) {
    for (const check of failedChecks(form, data, outcome)) {
      const params = { message: check.message };
      if (check.fields.length === 0) errors.push({ path: "", code: "check", params });
      for (const key of check.fields) errors.push({ path: pointer(key), code: "check", params });
    }
  }

  if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_FORM_DATA_KB * 1024) {
    errors.push({ path: "", code: "tooLarge", params: { limit: MAX_FORM_DATA_KB } });
  }
  return { valid: errors.length === 0, data, errors };
}

/**
 * Where in a table a refused value is.
 *
 * @param error - The refused value
 * @returns The field key, the row index, and the column key, or null when the
 *   error is not about one cell (or one row: `column` is then null)
 */
export function errorCell(error: FormError): { key: string; row: number; column: string | null } | null {
  const parts = error.path.split("/").map((p) => p.replaceAll("~1", "/").replaceAll("~0", "~"));
  if (parts[0] !== "" || parts.length < 3 || !/^\d+$/.test(parts[2]!)) return null;
  return { key: parts[1]!, row: Number(parts[2]), column: parts[3] ?? null };
}

/**
 * The field key a refused value belongs to.
 *
 * @param error - The refused value
 * @returns The key, or null when the error concerns the whole answer
 */
export function errorFieldKey(error: FormError): string | null {
  if (!error.path.startsWith("/")) return null;
  return error.path.slice(1).split("/")[0]!.replaceAll("~1", "/").replaceAll("~0", "~");
}
