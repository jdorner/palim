/**
 * Prefilled values of a form (`initial`, else a field's `default`).
 *
 * A prefilled value often comes from a machine (e.g. text recognition) and
 * may not fit its field. Such a value does not make the form unusable: the
 * field starts empty and the value is shown next to it as a hint, so the
 * person can correct it.
 *
 * @module
 */

import { evaluateForm } from "./evaluate";
import { columnFields, formFields, isRecord, pointer } from "./fields";
import { isFileField } from "./files";
import { MAX_TABLE_ROWS } from "./layout";
import { FORM_VERSION, type FormField, type FormSpec } from "./types";

/** Prefilled values of a form. */
export interface Prefill {
  /** Values that fit their field, by field key. Fields without one are absent. */
  values: Record<string, unknown>;
  /**
   * Values that do not fit their field, as text, by field key. A cell of a
   * table that does not fit is left empty; its hint has the cell's path as its
   * key (`/bookings/0/amount`, see `errorCell`).
   */
  hints: Record<string, string>;
}

/** A decimal number as text, with a point or a comma. */
const DECIMAL = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/;

/**
 * A German date (`20.10.2025`, `1.2.2025`). Only this one: with dots the day
 * comes first, while `02/12/2025` could be either.
 */
const DOTTED_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

/** Reads a JSON list written as text; null for anything else. */
function parseList(text: string): unknown[] | null {
  if (!text.trimStart().startsWith("[")) return null;
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Converts a prefilled value to the type of its field. Templates yield text,
 * so text is read as a number, a yes/no, or a list where the field needs one,
 * and a date written `DD.MM.YYYY` becomes `YYYY-MM-DD`.
 *
 * @returns The converted value, or undefined when it cannot be converted
 */
function convert(field: FormField, raw: unknown): unknown {
  const text = typeof raw === "string" ? raw.trim() : null;
  switch (field.kind) {
    case "number":
    case "integer":
      if (typeof raw === "number") return raw;
      return text !== null && DECIMAL.test(text) ? Number(text.replace(",", ".")) : undefined;
    case "boolean":
      if (typeof raw === "boolean") return raw;
      return text === "true" ? true : text === "false" ? false : undefined;
    case "select":
      return field.options.find((o) => String(o.value) === String(text ?? raw))?.value;
    case "date": {
      const dotted = text === null ? null : DOTTED_DATE.exec(text);
      if (!dotted) return typeof raw === "string" ? raw : undefined;
      return `${dotted[3]}-${dotted[2]!.padStart(2, "0")}-${dotted[1]!.padStart(2, "0")}`;
    }
    case "multiselect": {
      const list = Array.isArray(raw) ? raw : text !== null ? parseList(text) : null;
      return list?.map((v) => field.options.find((o) => String(o.value) === String(v))?.value ?? v);
    }
    default:
      if (typeof raw === "string") return raw;
      return typeof raw === "number" || typeof raw === "boolean" ? String(raw) : undefined;
  }
}

/** Reads one prefilled value: converted and checked, or a hint. */
function prefillValue(field: FormField, raw: unknown): { value: unknown } | { hint: string } {
  const value = convert(field, raw);
  const single = { version: FORM_VERSION, schema: { properties: { [field.key]: field.schema } } } as const;
  return value !== undefined && evaluateForm(single, { [field.key]: value }).valid
    ? { value }
    : { hint: hintText(raw) };
}

/**
 * Reads the prefilled rows of a table. Each cell is read like a field; a cell
 * that does not fit stays empty and gets a hint. Whether there are enough rows
 * and every required cell is filled is for the person to settle.
 *
 * @returns The rows, or null when the value is no list of objects
 */
function prefillTable(field: FormField, raw: unknown, key: string, hints: Record<string, string>): unknown[] | null {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? parseList(raw.trim()) : null;
  if (!list || list.length > MAX_TABLE_ROWS || !list.every(isRecord)) return null;
  const columns = columnFields(field);
  return list.map((row, r) => {
    const out: Record<string, unknown> = {};
    for (const column of columns) {
      const cell = Object.hasOwn(row, column.key) ? row[column.key] : undefined;
      if (isBlank(cell)) continue;
      const read = prefillValue(column, cell);
      if ("value" in read) out[column.key] = read.value;
      else hints[`${pointer(key)}${pointer(r)}${pointer(column.key)}`] = read.hint;
    }
    return out;
  });
}

/** Whether a value counts as no value. */
function isBlank(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Shows a value that does not fit as text. */
function hintText(raw: unknown): string {
  return typeof raw === "string" ? raw : JSON.stringify(raw);
}

/**
 * Reads the prefilled values of a form: `initial`, else the field's `default`.
 * Values are converted to the field's type and checked like an answer; one
 * that does not fit becomes a hint instead. Tables are read cell by cell.
 * File fields have none.
 *
 * @param form - The form, or null for none
 * @returns The values and the hints
 */
export function prefill(form: FormSpec | null): Prefill {
  const values: Record<string, unknown> = {};
  const hints: Record<string, string> = {};
  const initial = isRecord(form?.initial) ? form.initial : {};
  for (const field of formFields(form)) {
    if (isFileField(field) || field.kind === "unsupported") continue;
    const raw = Object.hasOwn(initial, field.key) ? initial[field.key] : field.schema.default;
    if (isBlank(raw)) continue;
    if (field.kind === "table") {
      const rows = prefillTable(field, raw, field.key, hints);
      if (rows) values[field.key] = rows;
      else hints[field.key] = hintText(raw);
      continue;
    }
    const read = prefillValue(field, raw);
    if ("value" in read) values[field.key] = read.value;
    else hints[field.key] = read.hint;
  }
  return { values, hints };
}
