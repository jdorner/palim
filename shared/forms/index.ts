/**
 * The form format: types, normalization, definition check, and evaluation.
 * See `docs-site/src/content/docs/reference/workflows/forms.md`.
 *
 * @module
 */

export { checkForm, MAX_FORM_FIELDS, MAX_PATTERN_LENGTH } from "./check";
export { type EvaluateFormOptions, errorFieldKey, evaluateForm, MAX_FORM_DATA_KB } from "./evaluate";
export { formFields } from "./fields";
export { isVersionedForm, normalizeForm } from "./normalize";
export type {
  FieldKind,
  FieldOption,
  FormError,
  FormErrorCode,
  FormField,
  FormProblem,
  FormResult,
  FormSpec,
  JsonSchema,
} from "./types";
export { FORM_VERSION } from "./types";
