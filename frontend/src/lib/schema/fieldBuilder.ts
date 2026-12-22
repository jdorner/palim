/**
 * Row models for the workflow editor's field builder (`FieldListEditor`), and
 * their conversion to and from what is stored in the workflow definition:
 *
 * - **Form mode**: a form (portal trigger or `humanTask` `form`), either
 *   versioned (`{ version, schema }`) or a plain JSON Schema object, limited to
 *   the field types of `shared/forms`.
 * - **Shape mode**: the `outputSchema` shorthand (leaf type names, nested
 *   maps, `[item]` arrays).
 *
 * Parsing is lossless or fails: a value the rows cannot represent exactly
 * yields `ok: false`, and the editor falls back to raw JSON instead of
 * dropping keywords. Pure (no browser dependencies) so it can be unit-tested.
 */
import { type FieldKind, FORM_VERSION, isVersionedForm, MAX_FILE_COUNT, MAX_FILE_SIZE_MB } from "$shared/forms";
import type { OutputSchemaShorthand, OutputSchemaShorthandValue } from "$shared/workflows";
import { translateCore as t } from "../i18nCore";

/** Input kinds of a form field (the field kinds of `shared/forms`). */
export const FORM_FIELD_TYPES = [
  "text",
  "textarea",
  "email",
  "url",
  "date",
  "datetime",
  "number",
  "integer",
  "boolean",
  "select",
  "multiselect",
  "file",
  "files",
  "table",
] as const satisfies readonly FieldKind[];

/** Input kind of a form field. */
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** Input kinds a column of a table may have: those with a single value. */
export const COLUMN_FIELD_TYPES = FORM_FIELD_TYPES.filter(
  (type) => type !== "multiselect" && type !== "file" && type !== "files" && type !== "table",
);

/** An option of a `select` field. */
export interface FormFieldOption {
  /** Submitted value. */
  value: string;
  /** Display label ("" = the value). */
  label: string;
}

/** One field of a form schema. */
export interface FormFieldRow {
  /** Property name. */
  key: string;
  /** Input kind. */
  type: FormFieldType;
  /** Display label (`title`; "" = the key). */
  label: string;
  /** Help text (`description`; "" = none). */
  description: string;
  /** Whether a value is required. */
  required: boolean;
  /** Default value as typed ("" = none; always for types without {@link hasDefault}); converted per type on output. */
  default: string;
  /** Options of a `select` or `multiselect` field. */
  options: FormFieldOption[];
  /** Accepted types of a `file` or `files` field ("" = any). */
  accept: string;
  /** Size limit per file in MB as typed ("" = the default). */
  maxSizeMb: string;
  /** Most files of a `files` field as typed ("" = the default). */
  maxFiles: string;
  /** Columns of a `table` field. */
  columns: FormFieldRow[];
}

/** Whether a form field type takes files. */
export const isFileType = (type: FormFieldType): boolean => type === "file" || type === "files";

/** Whether the editor offers a default for a form field type (others can have one only as JSON, or not at all). */
export const hasDefault = (type: FormFieldType): boolean =>
  type !== "datetime" && type !== "multiselect" && type !== "table" && !isFileType(type);

/** Leaf types of the output-schema shorthand. */
export const SHAPE_FIELD_TYPES = ["string", "number", "boolean", "object", "any"] as const;

/** Leaf type of a shape field. */
export type ShapeFieldType = (typeof SHAPE_FIELD_TYPES)[number];

/** One property of an output-schema shorthand. */
export interface ShapeFieldRow {
  /** Property name. */
  key: string;
  /** Type; `object` with children is a nested map, without one an open object. */
  type: ShapeFieldType;
  /** Whether the value is a list of this type. */
  array: boolean;
  /** Nested properties (only for `object`). */
  children: ShapeFieldRow[];
}

/** Result of converting a stored value into rows. */
export type RowsResult<T> = { ok: true; rows: T[] } | { ok: false; reason: string };

type JsonObject = Record<string, unknown>;

/** Root keywords of a form schema the rows can represent. */
const FORM_ROOT_KEYS = new Set(["type", "properties", "required"]);
/** Property keywords of a form field the rows can represent. */
const FORM_FIELD_KEYS = new Set([
  "type",
  "title",
  "description",
  "default",
  "format",
  "multiline",
  "enum",
  "anyOf",
  "items",
]);

/** Creates an empty form row. */
export function emptyFormRow(): FormFieldRow {
  return {
    key: "",
    type: "text",
    label: "",
    description: "",
    required: false,
    default: "",
    options: [],
    accept: "",
    maxSizeMb: "",
    maxFiles: "",
    columns: [],
  };
}

/** Creates an empty shape row. */
export function emptyShapeRow(): ShapeFieldRow {
  return { key: "", type: "string", array: false, children: [] };
}

/**
 * Whether a form row is untouched (as added by "Add field"). Blank rows are
 * skipped instead of reported, so adding a field does not flag an error.
 *
 * @param row - The row
 * @returns True when every property still has its initial value
 */
function isBlankFormRow(row: FormFieldRow): boolean {
  return (
    !row.key.trim() &&
    row.type === "text" &&
    !row.label &&
    !row.description &&
    !row.required &&
    !row.default &&
    row.options.length === 0 &&
    row.columns.length === 0
  );
}

/**
 * Whether a shape row is untouched (as added by "Add field").
 *
 * @param row - The row
 * @returns True when every property still has its initial value
 */
function isBlankShapeRow(row: ShapeFieldRow): boolean {
  return !row.key.trim() && row.type === "string" && !row.array && row.children.length === 0;
}

/** Whether a value is a plain (non-array) object. */
function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a key can be referenced as a plain template path segment
 * (`{{ trigger.payload.data.<key> }}`).
 *
 * @param key - The property name
 * @returns True for identifier-like keys
 */
export function isPlainKey(key: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(key);
}

/** Text formats with their own field type. */
const FORMAT_TYPES: Record<string, FormFieldType> = {
  date: "date",
  "date-time": "datetime",
  email: "email",
  uri: "url",
};

/** Reads the options of an enumeration of texts, or null when the node is anything else. */
function readOptions(node: JsonObject): FormFieldOption[] | null {
  if (node.enum !== undefined && node.anyOf !== undefined) return null;
  const { enum: values, anyOf: variants } = node;
  if (Array.isArray(values) && values.length > 0 && values.every((v) => typeof v === "string")) {
    return (values as string[]).map((value) => ({ value, label: "" }));
  }
  if (
    Array.isArray(variants) &&
    variants.length > 0 &&
    variants.every(
      (v) =>
        isObject(v) &&
        typeof v.const === "string" &&
        (v.title === undefined || typeof v.title === "string") &&
        Object.keys(v).every((k) => k === "const" || k === "title"),
    )
  ) {
    return (variants as { const: string; title?: string }[]).map((v) => ({ value: v.const, label: v.title ?? "" }));
  }
  return null;
}

/** Writes options as `enum`, or as `anyOf` when one has a label. */
function writeOptions(options: FormFieldOption[]): JsonObject {
  return options.some((o) => o.label !== "")
    ? { anyOf: options.map((o) => (o.label ? { const: o.value, title: o.label } : { const: o.value })) }
    : { enum: options.map((o) => o.value) };
}

/** Reads what a file field accepts into a row; false when the node is anything else. */
function readFileNode(node: JsonObject, row: FormFieldRow, extraKeys: string[] = []): boolean {
  const { accept, maxSizeMb } = node;
  if (node.type !== "object" || node.format !== "file") return false;
  if (Object.keys(node).some((k) => !["type", "format", "accept", "maxSizeMb", ...extraKeys].includes(k))) return false;
  if (accept !== undefined && typeof accept !== "string") return false;
  if (maxSizeMb !== undefined && typeof maxSizeMb !== "number") return false;
  row.accept = accept ?? "";
  row.maxSizeMb = maxSizeMb === undefined ? "" : String(maxSizeMb);
  return true;
}

/** Writes what a file field accepts. */
function writeFileNode(row: FormFieldRow): JsonObject {
  return {
    type: "object",
    format: "file",
    ...(row.accept.trim() ? { accept: row.accept.trim() } : {}),
    ...(row.maxSizeMb.trim() ? { maxSizeMb: Number(row.maxSizeMb) } : {}),
  };
}

/** Converts one property schema into a form row, or returns why it cannot. */
function propertyToRow(key: string, node: unknown, required: boolean): FormFieldRow | string {
  const unsupported = t("fieldBuilder.unsupportedField", { key });
  if (!isObject(node)) return unsupported;
  const { title, description } = node;
  if (title !== undefined && typeof title !== "string") return unsupported;
  if (description !== undefined && typeof description !== "string") return unsupported;
  const row: FormFieldRow = {
    ...emptyFormRow(),
    key,
    label: title ?? "",
    description: description ?? "",
    required,
  };

  if (node.type === "object") {
    row.type = "file";
    return readFileNode(node, row, ["title", "description"]) ? row : unsupported;
  }
  if (node.type === "array" && isObject(node.items) && node.items.type === "object" && node.items.format !== "file") {
    if (Object.keys(node).some((k) => !["type", "title", "description", "items"].includes(k))) return unsupported;
    const columns = objectSchemaToRows(node.items, ["type", "properties", "required"]);
    if (!columns.ok) return columns.reason;
    if (columns.rows.length === 0 || columns.rows.some((c) => !(COLUMN_FIELD_TYPES as string[]).includes(c.type))) {
      return unsupported;
    }
    row.type = "table";
    row.columns = columns.rows;
    return row;
  }
  if (node.type === "array" && isObject(node.items) && node.items.type === "object") {
    const { items, maxItems, ...rest } = node;
    if (Object.keys(rest).some((k) => !["type", "title", "description"].includes(k))) return unsupported;
    if (maxItems !== undefined && typeof maxItems !== "number") return unsupported;
    row.type = "files";
    row.maxFiles = maxItems === undefined ? "" : String(maxItems);
    return readFileNode(items as JsonObject, row) ? row : unsupported;
  }
  if (Object.keys(node).some((k) => !FORM_FIELD_KEYS.has(k))) return unsupported;

  if (node.type === "array") {
    const { items } = node;
    if (!isObject(items) || Object.keys(node).some((k) => !["type", "title", "description", "items"].includes(k))) {
      return unsupported;
    }
    if (Object.keys(items).some((k) => !["type", "enum", "anyOf"].includes(k))) return unsupported;
    if (items.type !== undefined && items.type !== "string") return unsupported;
    const options = readOptions(items);
    if (!options) return unsupported;
    row.type = "multiselect";
    row.options = options;
    return row;
  }
  if (node.items !== undefined) return unsupported;

  if (node.enum !== undefined || node.anyOf !== undefined) {
    if (node.type !== undefined && node.type !== "string") return unsupported;
    if (node.format !== undefined || node.multiline !== undefined) return unsupported;
    const options = readOptions(node);
    if (!options) return unsupported;
    row.options = options;
    if (node.default !== undefined && typeof node.default !== "string") return unsupported;
    row.type = "select";
    row.default = (node.default as string | undefined) ?? "";
    return row;
  }

  switch (node.type) {
    case "string": {
      const formatType = typeof node.format === "string" ? FORMAT_TYPES[node.format] : undefined;
      if (node.format !== undefined && !formatType) return unsupported;
      if (formatType === "datetime" && node.default !== undefined) return unsupported;
      if (node.multiline !== undefined && node.multiline !== true) return unsupported;
      if (node.format !== undefined && node.multiline !== undefined) return unsupported;
      if (node.default !== undefined && typeof node.default !== "string") return unsupported;
      row.type = formatType ?? (node.multiline ? "textarea" : "text");
      row.default = (node.default as string | undefined) ?? "";
      return row;
    }
    case "number":
    case "integer":
      if (node.format !== undefined || node.multiline !== undefined) return unsupported;
      if (node.default !== undefined && typeof node.default !== "number") return unsupported;
      row.type = node.type;
      row.default = node.default === undefined ? "" : String(node.default);
      return row;
    case "boolean":
      if (node.format !== undefined || node.multiline !== undefined) return unsupported;
      if (node.default !== undefined && typeof node.default !== "boolean") return unsupported;
      row.type = "boolean";
      row.default = node.default === undefined ? "" : String(node.default);
      return row;
    default:
      return unsupported;
  }
}

/**
 * Converts a form (portal trigger or humanTask `form`) into rows.
 *
 * @param schema - The versioned form or plain JSON Schema object, or undefined for none
 * @returns The rows, or why the schema cannot be edited as rows
 */
export function schemaToFormRows(schema: unknown): RowsResult<FormFieldRow> {
  if (schema === undefined || schema === null) return { ok: true, rows: [] };
  if (!isObject(schema)) return { ok: false, reason: t("fieldBuilder.notObjectSchema") };
  if (isVersionedForm(schema)) {
    const { version, schema: inner, ...rest } = schema;
    const keyword = version === FORM_VERSION ? Object.keys(rest)[0] : "version";
    if (keyword) return { ok: false, reason: t("fieldBuilder.unsupportedKeyword", { keyword }) };
    return isObject(inner) ? schemaToFormRows(inner) : { ok: false, reason: t("fieldBuilder.notObjectSchema") };
  }
  return objectSchemaToRows(schema, [...FORM_ROOT_KEYS]);
}

/** Converts an object schema (a form, or the rows of a table) into rows; `keys` are the keywords it may have. */
function objectSchemaToRows(schema: JsonObject, keys: string[]): RowsResult<FormFieldRow> {
  const extra = Object.keys(schema).find((k) => !keys.includes(k));
  if (extra) return { ok: false, reason: t("fieldBuilder.unsupportedKeyword", { keyword: extra }) };
  if (schema.type !== undefined && schema.type !== "object") {
    return { ok: false, reason: t("fieldBuilder.notObjectSchema") };
  }
  const properties = schema.properties ?? {};
  if (!isObject(properties)) return { ok: false, reason: t("fieldBuilder.notObjectSchema") };
  const required = schema.required ?? [];
  if (!Array.isArray(required) || required.some((k) => typeof k !== "string" || !(k in properties))) {
    return { ok: false, reason: t("fieldBuilder.unsupportedKeyword", { keyword: "required" }) };
  }
  const rows: FormFieldRow[] = [];
  for (const [key, node] of Object.entries(properties)) {
    const row = propertyToRow(key, node, required.includes(key));
    if (typeof row === "string") return { ok: false, reason: row };
    rows.push(row);
  }
  return { ok: true, rows };
}

/** Converts a row's default text into the typed default, or undefined for none. */
function typedDefault(row: FormFieldRow): unknown {
  if (row.default === "") return undefined;
  if (row.type === "number" || row.type === "integer") return Number(row.default);
  if (row.type === "boolean") return row.default === "true";
  return row.default;
}

/**
 * Converts form rows into a form. Rows with an empty key are skipped; call
 * {@link validateFormRows} first to report them.
 *
 * @param rows - The rows
 * @param versioned - Whether to write a versioned form instead of a plain JSON Schema object
 * @returns The form, or undefined when there are no fields
 */
export function formRowsToSchema(rows: FormFieldRow[], versioned = false): JsonObject | undefined {
  const { properties, required } = rowsToProperties(rows);
  if (Object.keys(properties).length === 0) return undefined;
  const schema = required.length > 0 ? { type: "object", properties, required } : { type: "object", properties };
  return versioned ? { version: FORM_VERSION, schema } : schema;
}

/** Converts rows into the `properties` and `required` of an object schema. */
function rowsToProperties(rows: FormFieldRow[]): { properties: JsonObject; required: string[] } {
  const properties: JsonObject = {};
  const required: string[] = [];
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    const node: JsonObject = {};
    switch (row.type) {
      case "text":
        node.type = "string";
        break;
      case "textarea":
        node.type = "string";
        node.multiline = true;
        break;
      case "date":
      case "datetime":
      case "email":
      case "url":
        node.type = "string";
        node.format = Object.keys(FORMAT_TYPES).find((format) => FORMAT_TYPES[format] === row.type);
        break;
      case "select":
        Object.assign(node, { type: "string" }, writeOptions(row.options));
        break;
      case "multiselect":
        node.type = "array";
        node.items = { type: "string", ...writeOptions(row.options) };
        break;
      case "file":
        Object.assign(node, writeFileNode(row));
        break;
      case "files":
        node.type = "array";
        node.items = writeFileNode(row);
        if (row.maxFiles.trim()) node.maxItems = Number(row.maxFiles);
        break;
      case "table": {
        const columns = rowsToProperties(row.columns);
        node.type = "array";
        node.items = {
          type: "object",
          properties: columns.properties,
          ...(columns.required.length > 0 ? { required: columns.required } : {}),
        };
        break;
      }
      default:
        node.type = row.type;
    }
    if (row.label) node.title = row.label;
    if (row.description) node.description = row.description;
    const def = typedDefault(row);
    if (def !== undefined) node.default = def;
    properties[key] = node;
    if (row.required) required.push(key);
  }
  return { properties, required };
}

/**
 * Checks form rows: keys present and unique, select fields with options,
 * defaults matching the type, limits of file fields in range, tables with
 * columns (checked the same way). Blank rows are ignored.
 *
 * @param rows - The rows
 * @param prefix - Key of the table whose columns these are (for messages; internal)
 * @returns The first error message, or null when valid
 */
export function validateFormRows(rows: FormFieldRow[], prefix = ""): string | null {
  const seen = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (isBlankFormRow(row)) continue;
    const name = row.key.trim();
    if (!name) {
      return prefix
        ? t("fieldBuilder.errors.emptyNestedKey", { path: prefix, index: i + 1 })
        : t("fieldBuilder.errors.emptyKey", { index: i + 1 });
    }
    const key = prefix ? `${prefix}.${name}` : name;
    if (row.type === "table") {
      if (!row.columns.some((c) => !isBlankFormRow(c))) return t("fieldBuilder.errors.noColumns", { key });
      const error = validateFormRows(row.columns, key);
      if (error) return error;
    }
    if (seen.has(name)) return t("fieldBuilder.errors.duplicateKey", { key });
    seen.add(name);
    if (row.type === "select" || row.type === "multiselect") {
      if (row.options.length === 0) return t("fieldBuilder.errors.noOptions", { key });
      const values = new Set<string>();
      for (const option of row.options) {
        if (option.value === "") return t("fieldBuilder.errors.emptyOption", { key });
        if (values.has(option.value)) return t("fieldBuilder.errors.duplicateOption", { key, value: option.value });
        values.add(option.value);
      }
      if (row.default !== "" && !values.has(row.default)) return t("fieldBuilder.errors.badDefault", { key });
    }
    if (isFileType(row.type)) {
      const size = row.maxSizeMb.trim() === "" ? 1 : Number(row.maxSizeMb);
      if (!(size > 0 && size <= MAX_FILE_SIZE_MB)) {
        return t("fieldBuilder.errors.badFileSize", { key, max: MAX_FILE_SIZE_MB });
      }
      const count = row.type === "file" || row.maxFiles.trim() === "" ? 1 : Number(row.maxFiles);
      if (!Number.isInteger(count) || count < 1 || count > MAX_FILE_COUNT) {
        return t("fieldBuilder.errors.badFileCount", { key, max: MAX_FILE_COUNT });
      }
    }
    if ((row.type === "number" || row.type === "integer") && row.default.trim() !== "") {
      const n = Number(row.default);
      if (!Number.isFinite(n) || (row.type === "integer" && !Number.isInteger(n))) {
        return t("fieldBuilder.errors.badDefault", { key });
      }
    }
  }
  return null;
}

/** Converts one shorthand value into a shape row, or returns why it cannot. */
function shorthandValueToRow(key: string, value: OutputSchemaShorthandValue, path: string): ShapeFieldRow | string {
  let inner: unknown = value;
  let array = false;
  if (Array.isArray(inner)) {
    array = true;
    inner = inner[0];
    if (Array.isArray(inner)) return t("fieldBuilder.unsupportedNestedArray", { path });
  }
  if (typeof inner === "string") {
    if (!(SHAPE_FIELD_TYPES as readonly string[]).includes(inner)) {
      return t("fieldBuilder.unsupportedType", { path, type: inner });
    }
    return { key, type: inner as ShapeFieldType, array, children: [] };
  }
  if (isObject(inner)) {
    if (Object.keys(inner).length === 0) return t("fieldBuilder.unsupportedEmptyObject", { path });
    const children = shorthandToShapeRows(inner as OutputSchemaShorthand, path);
    if (!children.ok) return children.reason;
    return { key, type: "object", array, children: children.rows };
  }
  return t("fieldBuilder.unsupportedType", { path, type: String(inner) });
}

/**
 * Converts an output-schema shorthand into rows.
 *
 * @param shorthand - The shorthand, or undefined for none
 * @param prefix - Dot-path of the shorthand (for messages; internal)
 * @returns The rows, or why the shorthand cannot be edited as rows
 */
export function shorthandToShapeRows(
  shorthand: OutputSchemaShorthand | undefined,
  prefix = "",
): RowsResult<ShapeFieldRow> {
  if (!shorthand) return { ok: true, rows: [] };
  const rows: ShapeFieldRow[] = [];
  for (const [key, value] of Object.entries(shorthand)) {
    const row = shorthandValueToRow(key, value, prefix ? `${prefix}.${key}` : key);
    if (typeof row === "string") return { ok: false, reason: row };
    rows.push(row);
  }
  return { ok: true, rows };
}

/** Converts shape rows into a shorthand map, skipping rows without a key. */
function shapeRowsToMap(rows: ShapeFieldRow[]): OutputSchemaShorthand {
  const map: OutputSchemaShorthand = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key) continue;
    const nested = row.type === "object" ? shapeRowsToMap(row.children) : {};
    const inner: OutputSchemaShorthandValue = Object.keys(nested).length > 0 ? nested : row.type;
    map[key] = row.array ? [inner] : inner;
  }
  return map;
}

/**
 * Converts shape rows into an output-schema shorthand.
 *
 * @param rows - The rows
 * @returns The shorthand, or undefined when there are no properties
 */
export function shapeRowsToShorthand(rows: ShapeFieldRow[]): OutputSchemaShorthand | undefined {
  const map = shapeRowsToMap(rows);
  return Object.keys(map).length > 0 ? map : undefined;
}

/**
 * Checks shape rows: keys present and unique on every level. Blank rows are
 * ignored.
 *
 * @param rows - The rows
 * @param prefix - Dot-path of the level (for messages; internal)
 * @returns The first error message, or null when valid
 */
export function validateShapeRows(rows: ShapeFieldRow[], prefix = ""): string | null {
  const seen = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (isBlankShapeRow(row)) continue;
    const key = row.key.trim();
    if (!key) {
      return prefix
        ? t("fieldBuilder.errors.emptyNestedKey", { path: prefix, index: i + 1 })
        : t("fieldBuilder.errors.emptyKey", { index: i + 1 });
    }
    const path = prefix ? `${prefix}.${key}` : key;
    if (seen.has(key)) return t("fieldBuilder.errors.duplicateKey", { key: path });
    seen.add(key);
    if (row.type === "object") {
      const error = validateShapeRows(row.children, path);
      if (error) return error;
    }
  }
  return null;
}
