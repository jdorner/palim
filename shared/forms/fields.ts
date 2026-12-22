/**
 * Reads the fields of a form from its JSON Schema.
 *
 * @module
 */

import type { FieldKind, FieldOption, FormField, FormSpec, JsonSchema } from "./types";

/** Texts longer than this get a multi-line input without `multiline: true`. */
const MULTILINE_FROM_LENGTH = 200;

/**
 * Whether a value is a plain (non-array) object.
 *
 * @param value - The value
 * @returns True for objects other than arrays and null
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * One segment of a JSON pointer, as used in the paths of refused values.
 *
 * @param key - A field key or row index
 * @returns The segment with its leading slash (`/amount`, `/0`)
 */
export function pointer(key: string | number): string {
  return `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

/**
 * Reads the choices of an enumeration: `enum`, or `anyOf` / `oneOf` whose
 * entries all have a `const`.
 *
 * @param node - The schema node
 * @returns The choices, or null when the node is no enumeration
 */
export function enumOptions(node: JsonSchema): FieldOption[] | null {
  const usable = (v: unknown): v is string | number => typeof v === "string" || typeof v === "number";
  if (Array.isArray(node.enum)) {
    return node.enum.filter(usable).map((value) => ({ value, label: String(value) }));
  }
  const variants = node.anyOf ?? node.oneOf;
  if (!Array.isArray(variants) || variants.length === 0) return null;
  if (!variants.every((v) => isRecord(v) && usable(v.const))) return null;
  return (variants as JsonSchema[]).map((v) => ({
    value: v.const as string | number,
    label: typeof v.title === "string" ? v.title : String(v.const),
  }));
}

/** The choices of a multiple choice (`array` of an enumeration), or null when the node is none. */
function multipleOptions(node: JsonSchema): FieldOption[] | null {
  return node.type === "array" && isRecord(node.items) ? enumOptions(node.items) : null;
}

/** Whether a node describes a file. */
function isFileNode(node: unknown): boolean {
  return isRecord(node) && node.type === "object" && node.format === "file";
}

/** Whether a node describes a table: a list of objects that are no files. */
function isTableNode(node: JsonSchema): boolean {
  return node.type === "array" && isRecord(node.items) && node.items.type === "object" && !isFileNode(node.items);
}

/** Determines the field kind of a property. */
function fieldKind(node: JsonSchema): FieldKind {
  if (isFileNode(node)) return "file";
  if (node.type === "array" && isFileNode(node.items)) return "files";
  if (isTableNode(node)) return "table";
  if (multipleOptions(node)) return "multiselect";
  if (enumOptions(node)) return "select";
  switch (node.type) {
    case "string":
      if (node.format === "date") return "date";
      if (node.format === "date-time") return "datetime";
      if (node.format === "email") return "email";
      if (node.format === "uri") return "url";
      if (node.multiline === true) return "textarea";
      return typeof node.maxLength === "number" && node.maxLength > MULTILINE_FROM_LENGTH ? "textarea" : "text";
    case "number":
    case "integer":
    case "boolean":
      return node.type;
    default:
      return "unsupported";
  }
}

/**
 * Lists the fields of a form, in property order.
 *
 * @param form - The form, or null for none
 * @returns The fields
 */
export function formFields(form: FormSpec | null): FormField[] {
  return schemaFields(form?.schema);
}

/**
 * The columns of a table field: the properties of its rows, read like the
 * fields of a form.
 *
 * @param field - A field of kind `table` (any other field has none)
 * @returns The columns
 */
export function columnFields(field: Pick<FormField, "kind" | "schema">): FormField[] {
  return field.kind === "table" ? schemaFields(field.schema.items) : [];
}

/** Lists the fields of an object schema. */
function schemaFields(schema: unknown): FormField[] {
  if (!isRecord(schema) || !isRecord(schema.properties)) return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  const fields: FormField[] = [];
  for (const [key, node] of Object.entries(schema.properties)) {
    // Assigning this key would replace the data object's prototype.
    if (!isRecord(node) || key === "__proto__") continue;
    fields.push({
      key,
      label: typeof node.title === "string" && node.title !== "" ? node.title : key,
      description: typeof node.description === "string" && node.description !== "" ? node.description : null,
      kind: fieldKind(node),
      required: required.has(key),
      options: multipleOptions(node) ?? enumOptions(node) ?? [],
      schema: node,
    });
  }
  return fields;
}
