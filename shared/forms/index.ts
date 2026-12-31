/**
 * The form format: types, normalization, definition check, and evaluation.
 * See `docs-site/src/content/docs/reference/workflows/forms.md`.
 *
 * @module
 */

export { checkForm, MAX_FORM_FIELDS, MAX_PATTERN_LENGTH } from "./check";
export { type EvaluateFormOptions, errorCell, errorFieldKey, evaluateForm, MAX_FORM_DATA_KB } from "./evaluate";
export {
  compileExpression,
  type Expression,
  type ExpressionName,
  evaluateExpression,
  MAX_EXPRESSION_LENGTH,
} from "./expression";
export { columnFields, formFields, pointer } from "./fields";
export {
  DEFAULT_FILE_COUNT,
  DEFAULT_FILE_SIZE_MB,
  type FileRef,
  type FileRules,
  type FormFile,
  fileRules,
  formDataSchema,
  isFileField,
  MAX_FILE_COUNT,
  MAX_FILE_SIZE_MB,
  matchesAccept,
} from "./files";
export { type Prefill, prefill } from "./initial";
export {
  type ColumnsBlock,
  type FieldBlock,
  type FilesBlock,
  type GroupBlock,
  type LayoutBlock,
  type LayoutItem,
  layoutItems,
  MAX_LAYOUT_FILES,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  type MarkdownBlock,
  type NoticeBlock,
  type NoticeTone,
  readFileEntries,
  settleLayout,
  TABLE_FIELD_OPTIONS,
  type TableBlock,
  type TableColumn,
  type TaskFile,
  tableColumns,
  tableRows,
  taskFiles,
  walkLayout,
} from "./layout";
export { isHiddenColumn, isLockedColumn, lockedCells } from "./locked";
export { isVersionedForm, normalizeForm } from "./normalize";
export {
  checkRules,
  type FieldRules,
  type FormCheck,
  type FormState,
  failedChecks,
  formState,
  MAX_FORM_RULES,
  type TableState,
  VISIBLE_BLOCK_TYPES,
} from "./rules";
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
