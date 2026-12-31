/**
 * Types of the form format (`FormSpec`).
 *
 * A form describes structured input from a person: which fields there are and
 * what makes an answer valid. The format knows neither Palim nor workflows;
 * this directory imports nothing from outside it (enforced by a test), so the
 * server and every client run the same code.
 *
 * @module
 */

import type { LayoutItem } from "./layout";
import type { FieldRules, FormCheck } from "./rules";

/** A JSON Schema node as a loosely typed record. */
export type JsonSchema = Record<string, unknown>;

/** The current version of the form format. */
export const FORM_VERSION = 1;

/** A form in the current format. */
export interface FormSpec {
  /** Format version. */
  version: typeof FORM_VERSION;
  /** JSON Schema object describing the submitted data, one property per field. */
  schema: JsonSchema;
  /**
   * Prefilled values by field key; they replace a field's `default`. A value
   * that does not fit its field is shown as a hint instead (see `prefill`).
   */
  initial?: Record<string, unknown>;
  /**
   * Rules by field key, or by `<table>[].<column>` for a column: when a field
   * is shown or required, and computed values (see `rules.ts`).
   */
  rules?: Record<string, FieldRules>;
  /** Checks across fields. */
  checks?: FormCheck[];
  /** How the form is shown: field order, groups, columns, content blocks (see `layout.ts`). */
  layout?: LayoutItem[];
}

/** Kind of a form field. `unsupported` marks a schema no field type matches. */
export type FieldKind =
  | "text"
  | "textarea"
  | "email"
  | "url"
  | "date"
  | "datetime"
  | "number"
  | "integer"
  | "boolean"
  | "select"
  | "multiselect"
  | "file"
  | "files"
  | "table"
  | "unsupported";

/** A choice of a `select` or `multiselect` field. */
export interface FieldOption {
  /** Submitted value. */
  value: string | number;
  /** Display label. */
  label: string;
}

/** A field of a form. */
export interface FormField {
  /** Property name. */
  key: string;
  /** Label (schema `title`, else the key). */
  label: string;
  /** Help text (schema `description`). */
  description: string | null;
  /** Field kind. */
  kind: FieldKind;
  /** Whether a value is required. */
  required: boolean;
  /** Choices of a `select` or `multiselect` field. */
  options: FieldOption[];
  /** The property schema. */
  schema: JsonSchema;
}

/**
 * Why a value was refused. `check` is a failed check of the form; its
 * `params.message` is the author's text. `file` means an uploaded file is gone (expired, or
 * not uploaded for this field). `locked` is a table row whose hidden or
 * read-only cells were changed, or that may not be added. Clients translate the code; `params` fills in the
 * details (e.g. `{ limit: 10 }`).
 */
export type FormErrorCode =
  | "required"
  | "type"
  | "option"
  | "format"
  | "pattern"
  | "minLength"
  | "maxLength"
  | "minimum"
  | "maximum"
  | "exclusiveMinimum"
  | "exclusiveMaximum"
  | "multipleOf"
  | "minItems"
  | "maxItems"
  | "file"
  | "locked"
  | "tooLarge"
  | "check";

/** A refused value. */
export interface FormError {
  /** JSON pointer of the value, e.g. `/amount` ("" = the whole answer). */
  path: string;
  /** What is wrong. */
  code: FormErrorCode;
  /** Details for the message: `limit`, `format`, or the `message` of a check. */
  params?: Record<string, string | number>;
}

/** Outcome of `evaluateForm`. */
export interface FormResult {
  /** Whether the data may be accepted. */
  valid: boolean;
  /**
   * The cleaned data: every declared field and nothing else. Empty fields are
   * `null`, an empty list (multiple choice, files) is `[]`. Files are still
   * references (`{ id }`); the server resolves them.
   */
  data: Record<string, unknown>;
  /** Refused values, in field order. */
  errors: FormError[];
}

/** A mistake in a form definition, for its author. */
export interface FormProblem {
  /** Where, as a dot path (e.g. `schema.properties.amount`; "" = the form). */
  path: string;
  /** What is wrong and how to write it instead. */
  message: string;
}
