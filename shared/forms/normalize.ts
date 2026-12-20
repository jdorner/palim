/**
 * Turns every accepted notation of a form into a {@link FormSpec}.
 *
 * @module
 */

import { isRecord } from "./fields";
import { FORM_VERSION, type FormSpec, type JsonSchema } from "./types";

/**
 * Whether a form is written in the versioned format rather than as a plain
 * JSON Schema, the notation from before the format had versions.
 *
 * @param form - The form as authored
 * @returns True when it has a `version`
 */
export function isVersionedForm(form: unknown): boolean {
  return isRecord(form) && "version" in form;
}

/**
 * Converts a form as authored or stored into a {@link FormSpec}. This is the
 * only place that knows the old notation. It does not check the form; see
 * `checkForm`.
 *
 * @param form - A versioned form, a plain JSON Schema object, or nothing
 * @returns The form, or null when there is none
 */
export function normalizeForm(form: unknown): FormSpec | null {
  if (!isRecord(form)) return null;
  if (!isVersionedForm(form)) return { version: FORM_VERSION, schema: form };
  return { ...form, version: FORM_VERSION, schema: isRecord(form.schema) ? (form.schema as JsonSchema) : {} };
}
