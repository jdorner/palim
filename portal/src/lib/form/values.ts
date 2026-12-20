/**
 * Conversion between form data and the values of input elements.
 *
 * What a form contains and whether an answer is valid is decided by
 * `shared/forms`, the same code the server runs.
 *
 * @module
 */

import type { FormField } from "$shared/forms";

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

/** The initial value of one input. */
function initialValue(field: FormField): unknown {
  const preset = field.schema.default;
  switch (field.kind) {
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
 * Initial input values: schema defaults, `false` for yes/no, otherwise empty.
 *
 * @param fields - The form fields
 * @returns The initial value per key
 */
export function initialValues(fields: FormField[]): Record<string, unknown> {
  return Object.fromEntries(fields.map((field) => [field.key, initialValue(field)]));
}

/**
 * Converts input values into form data: empty fields are omitted, numbers
 * parsed, and dates with time get their zone offset.
 *
 * @param fields - The form fields
 * @param values - The input values
 * @returns The data to check and submit
 */
export function collectData(fields: FormField[], values: Record<string, unknown>): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const raw = values[field.key];
    if (raw === "" || raw === undefined || raw === null || field.kind === "unsupported") continue;
    if (field.kind === "number" || field.kind === "integer") {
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
