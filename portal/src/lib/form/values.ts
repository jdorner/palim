/**
 * Conversion between form data and the values of input elements.
 *
 * What a form contains and whether an answer is valid is decided by
 * `shared/forms`, the same code the server runs.
 *
 * @module
 */

import { columnFields, type FormField, isFileField, lockedCells } from "$shared/forms";
import type { FileItem } from "./uploads.svelte";

/**
 * Formats a date as the value of a `datetime-local` input, in the local zone.
 *
 * @param iso - An ISO 8601 date and time
 * @returns `YYYY-MM-DDTHH:mm`, or "" for an unusable value
 */
export function toLocalDateTime(iso: unknown): string {
  const date = new Date(typeof iso === "string" ? iso : Number.NaN);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

/**
 * Adds the local zone's offset to the value of a `datetime-local` input.
 *
 * @param local - `YYYY-MM-DDTHH:mm`, optionally with seconds
 * @returns The ISO 8601 date and time with offset (unchanged when it is not a date)
 */
export function fromLocalDateTime(local: string): string {
  const date = new Date(local);
  if (Number.isNaN(date.getTime())) return local;
  const offset = -date.getTimezoneOffset();
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  return `${local}${offset < 0 ? "-" : "+"}${pad(offset / 60)}:${pad(offset % 60)}`;
}

/**
 * The input values of a new table row: each column's `default`, else empty.
 *
 * @param field - A table field
 * @returns The input values by column key
 */
export function newRow(field: FormField): Record<string, unknown> {
  const columns = columnFields(field);
  const defaults = Object.fromEntries(
    columns.filter((c) => c.schema.default !== undefined).map((c) => [c.key, c.schema.default]),
  );
  return initialValues(columns, defaults);
}

/**
 * The input value for a value of a field: the initial value of a prefilled
 * field, and the value shown for a computed one.
 *
 * @param field - The field
 * @param preset - The value (undefined: none)
 * @returns The input value
 */
export function inputValue(field: FormField, preset: unknown): unknown {
  switch (field.kind) {
    case "file":
    case "files":
      return [];
    case "table": {
      const columns = columnFields(field);
      const rows = Array.isArray(preset) ? preset : [];
      return rows.map((row) => initialValues(columns, row && typeof row === "object" ? row : {}));
    }
    case "multiselect":
      return Array.isArray(preset) ? [...preset] : [];
    case "boolean":
      return preset === true;
    case "datetime":
      return toLocalDateTime(preset);
    // The options of a select element have text values.
    case "select":
      return preset === undefined ? "" : String(preset);
    default:
      return preset ?? "";
  }
}

/**
 * Initial input values: the prefilled ones, `false` for yes/no, otherwise empty.
 *
 * @param fields - The form fields
 * @param preset - Prefilled values that fit their field (`prefill(form).values`)
 * @returns The initial value per key
 */
export function initialValues(fields: FormField[], preset: Record<string, unknown> = {}): Record<string, unknown> {
  return Object.fromEntries(
    fields.map((field) => [
      field.key,
      inputValue(field, Object.hasOwn(preset, field.key) ? preset[field.key] : undefined),
    ]),
  );
}

/**
 * Initial values for a form that was changed while it was being filled in:
 * inputs of fields that still exist with the same type are kept. The rows of a
 * table with hidden or read-only columns are kept only while they still belong
 * to the prefilled ones, because the server refuses others.
 *
 * @param before - The fields so far
 * @param after - The fields now
 * @param values - The input values so far
 * @param preset - Prefilled values of the changed form, for its new fields
 * @returns The values for the new fields
 */
export function carryOver(
  before: FormField[],
  after: FormField[],
  values: Record<string, unknown>,
  preset: Record<string, unknown> = {},
): Record<string, unknown> {
  const next = initialValues(after, preset);
  for (const field of after) {
    const { key, kind } = field;
    if (!(key in values) || !before.some((f) => f.key === key && f.kind === kind)) continue;
    const rows = kind === "table" ? collectData([field], values)[key] : null;
    if (Array.isArray(rows) && lockedCells(field, rows, preset[key])?.includes(null)) continue;
    next[key] = values[key];
  }
  return next;
}

/**
 * Converts input values into form data: empty fields are omitted, numbers
 * parsed, dates with time get their zone offset, files become references
 * to their uploads, and the rows of a table are converted cell by cell (every
 * row is kept, so the path of a refused cell matches its row on screen). A file that is not uploaded yet has a placeholder as its ID,
 * so it counts as given; see `checkAnswer`.
 *
 * @param fields - The form fields
 * @param values - The input values
 * @returns The data to check and submit
 */
export function collectData(fields: FormField[], values: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.key];
    if (isFileField(field)) {
      const refs = ((raw ?? []) as Pick<FileItem, "id" | "key">[]).map(({ id, key }) => ({ id: id ?? key }));
      if (field.kind === "files") data[field.key] = refs;
      else if (refs[0]) data[field.key] = refs[0];
      continue;
    }
    if (raw === "" || raw === undefined || raw === null || field.kind === "unsupported") continue;
    if (field.kind === "table") {
      const columns = columnFields(field);
      const rows = Array.isArray(raw) ? raw : [];
      data[field.key] = rows.map((row) => collectData(columns, row && typeof row === "object" ? row : {}));
    } else if (field.kind === "number" || field.kind === "integer") {
      const n = Number(raw);
      data[field.key] = Number.isNaN(n) ? raw : n;
    } else if (field.kind === "select") {
      data[field.key] = field.options.find((o) => String(o.value) === String(raw))?.value ?? raw;
    } else if (field.kind === "datetime") {
      data[field.key] = fromLocalDateTime(String(raw));
    } else {
      data[field.key] = raw;
    }
  }
  return data;
}
