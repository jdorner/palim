/**
 * Checks an answer before sending it and puts refused values into words.
 *
 * @module
 */

import {
  columnFields,
  errorCell,
  errorFieldKey,
  evaluateForm,
  type FormError,
  type FormField,
  type FormFile,
  type FormSpec,
  fileRules,
  formFields,
  isFileField,
} from "$shared/forms";
import { i18n, t } from "../i18n.svelte";
import type { FileItem } from "./uploads.svelte";
import { collectData } from "./values";

/** Refused values in the user's language. */
export interface AnswerErrors {
  /** Message per field key. */
  fields: Record<string, string>;
  /** Summary for the whole form. */
  summary: string;
}

/**
 * The fields of a form as shown: a file field without a title is called
 * "Photo" or "File" instead of its key.
 *
 * @param form - The form (null = no form)
 * @returns The fields
 */
export function shownFields(form: FormSpec | null): FormField[] {
  return formFields(form).map((field) => {
    if (!isFileField(field) || field.schema.title) return field;
    const onlyImages = fileRules(field)
      .accept?.split(",")
      .every((type) => type.trim().startsWith("image/"));
    const name = onlyImages ? "photo" : "file";
    return { ...field, label: t(`form.file.${field.kind === "files" ? `${name}s` : name}`) };
  });
}

/** The message for one refused value; `field` is the field it is about (a table counts rows). */
function errorText(error: FormError, field?: FormField): string {
  const { code, params = {} } = error;
  // The author's text: a check of the form.
  if (code === "check") return String(params.message ?? "");
  if (code === "format") return t(`form.errors.format.${params.format}`);
  const limit = typeof params.limit === "number" ? i18n.current.format.number(params.limit) : "";
  if (field?.kind === "table" && (code === "minItems" || code === "maxItems")) {
    return t(`form.errors.rows.${code}`, { limit });
  }
  return t(`form.errors.${code}`, { limit });
}

/**
 * Puts refused values into words. Used for the client's own check and for the
 * errors of a `422` response, which have the same format. A refused cell of a
 * table gets its message under its path (`/rows/0/amount`); its table gets a
 * message that points to the rows.
 *
 * @param fields - The form fields
 * @param errors - The refused values
 * @returns The messages
 */
export function describeErrors(fields: FormField[], errors: FormError[]): AnswerErrors {
  const byKey: Record<string, string> = {};
  const general: string[] = [];
  for (const error of errors) {
    const key = errorFieldKey(error);
    const field = fields.find((f) => f.key === key);
    if (key === null || !field) {
      general.push(errorText(error));
      continue;
    }
    const cell = field.kind === "table" ? errorCell(error) : null;
    if (!cell) {
      byKey[key] ??= errorText(error, field);
      continue;
    }
    const column = columnFields(field).find((c) => c.key === cell.column);
    if (column) byKey[error.path] ??= errorText(error, column);
    byKey[key] ??= error.code === "locked" ? errorText(error) : t("form.table.checkRows");
  }
  if (general.length > 0) return { fields: byKey, summary: general[0]! };
  const labels = fields.filter((f) => f.key in byKey).map((f) => f.label);
  const missingOnly = errors.every((e) => e.code === "required");
  return {
    fields: byKey,
    summary: t(missingOnly ? "form.missingFields" : "form.invalidFields", { fields: labels.join(", ") }),
  };
}

/**
 * Collects the input values and checks them like the server will.
 *
 * @param form - The form (null = nothing to fill in)
 * @param values - The input values
 * @param complete - Whether the form must be complete for this answer
 * @param outcome - The id of the answer given (null: none), for rules and checks that depend on it
 * @returns The data to send, and the errors when it must not be sent
 */
export function checkAnswer(
  form: FormSpec | null,
  values: Record<string, unknown>,
  complete = true,
  outcome: string | null = null,
): { data: Record<string, unknown>; errors: AnswerErrors | null } {
  if (!form) return { data: {}, errors: null };
  const fields = shownFields(form);
  const data = collectData(fields, values);
  const { errors } = evaluateForm(form, data, { complete, outcome });
  return { data, errors: errors.length > 0 ? describeErrors(fields, errors) : checkUploads(fields, values) };
}

/** Refuses an answer whose files are not all uploaded. */
function checkUploads(fields: FormField[], values: Record<string, unknown>): AnswerErrors | null {
  const found: Record<string, string> = {};
  for (const field of fields.filter(isFileField)) {
    const states = ((values[field.key] ?? []) as FileItem[]).map((item) => item.status);
    if (states.includes("failed")) found[field.key] = t("form.file.notUploaded");
    else if (states.some((status) => status !== "done")) found[field.key] = t("form.file.stillUploading");
  }
  const messages = Object.values(found);
  return messages.length > 0 ? { fields: found, summary: messages[0]! } : null;
}

/**
 * Moves the focus to the first field with an error, so it is visible and read out.
 *
 * @param fields - The form fields
 * @param errors - Messages by field key
 */
export function focusFirstError(fields: FormField[], errors: Record<string, string>): void {
  const first = fields.find((f) => f.key in errors);
  if (!first) return;
  // In a table, the first refused cell (errors are in row order).
  const cell = Object.keys(errors)
    .map((path) => errorCell({ path, code: "type" }))
    .find((c) => c?.key === first.key && c.column !== null);
  const id = cell ? `field-${first.key}-${cell.row}-${cell.column}` : `field-${first.key}`;
  document.getElementById(id)?.focus();
}

/**
 * Formats a submitted value for display: option labels, yes/no, local dates.
 *
 * @param field - The field (undefined when the form no longer has it)
 * @param value - The submitted value
 * @returns The text ("" for an empty field)
 */
export function displayValue(field: FormField | undefined, value: unknown): string {
  if (value === null || value === undefined) return "";
  const label = (v: unknown) => field?.options.find((o) => o.value === v)?.label ?? String(v);
  if (field?.kind === "multiselect" && Array.isArray(value)) return value.map(label).join(", ");
  if (field?.kind === "table" && Array.isArray(value)) return t("form.table.rowCount", { count: value.length });
  if (field?.kind === "select") return label(value);
  if (field && isFileField(field)) {
    const files = (Array.isArray(value) ? value : [value]) as Partial<FormFile>[];
    return files.map((file) => file.name ?? "").join("\n");
  }
  if (typeof value === "boolean") return t(value ? "tasks.yes" : "tasks.no");
  if (typeof value === "number") return i18n.current.format.number(value, { maximumFractionDigits: 20 });
  if (field?.kind === "date") {
    // A date has no time zone: formatting it as UTC keeps the day.
    const day = Date.parse(`${value}T00:00:00Z`);
    if (Number.isNaN(day)) return String(value);
    return i18n.current.format.date(day, { dateStyle: "medium", timeZone: "UTC" });
  }
  if (field?.kind === "datetime") {
    const time = Date.parse(String(value));
    return Number.isNaN(time) ? String(value) : i18n.current.format.date(time);
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}
