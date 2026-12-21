/**
 * Checks and cleans submitted form data. Runs on the server, which decides,
 * and in clients, which show the same errors before sending.
 *
 * @module
 */

import { formFields, isRecord } from "./fields";
import { type FileRef, fileRules } from "./files";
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
   * patterns: for answers such as "Reject" that do not need the form.
   */
  complete?: boolean;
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
const isListKind = (field: FormField) => field.kind === "multiselect" || field.kind === "files";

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
 * choice and a list of files), so the result always has exactly the declared fields. A field of an
 * unsupported type cannot be filled in: it yields its schema `default`,
 * whatever was submitted.
 *
 * @param form - The form
 * @param input - The submitted data
 * @param options - Whether the form must be complete
 * @returns The cleaned data and the refused values
 */
export function evaluateForm(form: FormSpec, input: unknown, options: EvaluateFormOptions = {}): FormResult {
  const complete = options.complete ?? true;
  const data: Record<string, unknown> = {};
  const errors: FormError[] = [];
  if (!isRecord(input)) return { valid: false, data, errors: [{ path: "", code: "type" }] };

  for (const field of formFields(form)) {
    const path = `/${field.key.replaceAll("~", "~0").replaceAll("/", "~1")}`;
    const submitted = Object.hasOwn(input, field.key) ? input[field.key] : undefined;
    const value = field.kind === "unsupported" ? field.schema.default : submitted;
    if (isEmpty(value)) {
      data[field.key] = isListKind(field) ? [] : null;
      if (complete && field.required) errors.push({ path, code: "required" });
      continue;
    }
    const issue = field.kind === "unsupported" ? null : checkValue(field, value, complete);
    if (issue) errors.push({ path, ...issue });
    data[field.key] = cleanValue(field, value);
  }

  if (new TextEncoder().encode(JSON.stringify(data)).length > MAX_FORM_DATA_KB * 1024) {
    errors.push({ path: "", code: "tooLarge", params: { limit: MAX_FORM_DATA_KB } });
  }
  return { valid: errors.length === 0, data, errors };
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
