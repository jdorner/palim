/**
 * Converts between canonical JSON Schema and the output-schema shorthand the
 * editor shows, and compares a hand-authored shorthand with a built-in one.
 * Pure and dependency-free, so backend and frontend can import it.
 *
 * @module
 */

import type { OutputSchema, OutputSchemaShorthand, OutputSchemaShorthandValue } from "./workflows";

/** Maximum nesting depth; deeper nodes collapse to `"any"`. */
const MAX_DEPTH = 8;

/** JSON Schema `type` names that map to a shorthand leaf. */
const LEAF_TYPES: Record<string, OutputSchemaShorthandValue> = {
  string: "string",
  number: "number",
  integer: "number",
  boolean: "boolean",
};

/**
 * Returns the JSON Schema `type` names a node declares, dropping `"null"`
 * (the shorthand has no nullability), including the variants of an
 * `anyOf`/`oneOf` and the type of `const`/`enum` values.
 *
 * @param node - The JSON Schema node
 * @returns The declared type names, or an empty array when none is declared
 */
function declaredTypes(node: Record<string, unknown>): string[] {
  const types = new Set<string>();
  const add = (type: unknown) => {
    if (typeof type === "string" && type !== "null") types.add(type);
  };
  if (Array.isArray(node.type)) node.type.forEach(add);
  else add(node.type);
  if ("const" in node && node.const !== null) add(typeof node.const);
  if (Array.isArray(node.enum)) for (const value of node.enum) if (value !== null) add(typeof value);
  return [...types];
}

/**
 * Whether a JSON Schema node describes only `null` (`{ type: "null" }`).
 *
 * @param node - The JSON Schema node
 * @returns True for a null-only node
 */
function isNullNode(node: unknown): boolean {
  return node !== null && typeof node === "object" && (node as { type?: unknown }).type === "null";
}

/**
 * Converts one JSON Schema node to a shorthand value.
 *
 * @param node - The JSON Schema node
 * @param depth - Current nesting depth
 * @returns The shorthand value (`"any"` for anything it cannot express)
 */
function convertNode(node: unknown, depth: number): OutputSchemaShorthandValue {
  if (depth > MAX_DEPTH || node === null || typeof node !== "object" || Array.isArray(node)) return "any";
  const schema = node as Record<string, unknown>;

  const variants = (Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : [])
    .filter((variant) => !isNullNode(variant))
    .map((variant) => convertNode(variant, depth));
  if (variants.length > 0) {
    const first = JSON.stringify(variants[0]);
    return variants.every((variant) => JSON.stringify(variant) === first) ? variants[0]! : "any";
  }

  const types = declaredTypes(schema);
  const type = types.length === 1 ? types[0]! : types.length === 0 && "properties" in schema ? "object" : undefined;
  if (!type) return "any";
  if (type === "array") return [convertNode(schema.items, depth + 1)];
  if (type === "object") {
    const properties = schema.properties;
    if (!properties || typeof properties !== "object" || Object.keys(properties).length === 0) return "object";
    const map: OutputSchemaShorthand = {};
    for (const [key, child] of Object.entries(properties)) map[key] = convertNode(child, depth + 1);
    return map;
  }
  return LEAF_TYPES[type] ?? "any";
}

/**
 * Converts a JSON Schema describing an object to the output-schema shorthand.
 *
 * Mapping: `string`, `number`/`integer`, `boolean` become leaf hints, an object
 * with properties a nested map, an object without properties `"object"`, an
 * array `[item]`. A nullable type (`["string", "null"]`, an `anyOf` with a null
 * variant) maps to its non-null type; anything else the shorthand cannot express
 * (unions of different shapes, missing types) becomes `"any"`. Never throws.
 *
 * @param schema - The JSON Schema (e.g. a built-in trigger or step output schema)
 * @returns The shorthand map, or undefined when the schema does not describe an
 *   object with at least one property
 */
export function jsonSchemaToShorthand(schema: OutputSchema | null | undefined): OutputSchemaShorthand | undefined {
  try {
    const converted = convertNode(schema, 0);
    return typeof converted === "object" && !Array.isArray(converted) ? converted : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Collects the paths where a shorthand value contradicts the built-in one.
 *
 * @param custom - The hand-authored value
 * @param builtin - The built-in value
 * @param path - Path of the value (empty at the top level)
 * @param out - Collected contradicting paths
 */
function collectConflicts(
  custom: OutputSchemaShorthandValue,
  builtin: OutputSchemaShorthandValue,
  path: string,
  out: string[],
): void {
  if (custom === "any" || builtin === "any") return;
  if (Array.isArray(custom) || Array.isArray(builtin)) {
    if (Array.isArray(custom) && Array.isArray(builtin)) collectConflicts(custom[0], builtin[0], `${path}[]`, out);
    else out.push(path);
    return;
  }
  const customIsMap = typeof custom === "object";
  const builtinIsMap = typeof builtin === "object";
  if (customIsMap && builtinIsMap) {
    for (const key of Object.keys(custom)) {
      const childPath = path ? `${path}.${key}` : key;
      const builtinChild = (builtin as OutputSchemaShorthand)[key];
      if (builtinChild === undefined) out.push(childPath);
      else collectConflicts(custom[key]!, builtinChild, childPath, out);
    }
    return;
  }
  // An open object is compatible with any map.
  if ((customIsMap && builtin === "object") || (builtinIsMap && custom === "object")) return;
  if (custom !== builtin) out.push(path);
}

/**
 * Lists the fields of a hand-authored output schema that contradict the
 * built-in one: fields the built-in schema does not have (below a map it fully
 * describes) and fields declared with a different type. `"any"` and an open
 * `"object"` are compatible with everything below them. Fields the
 * hand-authored schema leaves out are not reported. Never throws.
 *
 * @param custom - The hand-authored shorthand
 * @param builtin - The built-in shorthand
 * @returns Dotted paths of the contradicting fields (array items as `path[]`)
 */
export function shorthandConflicts(custom: OutputSchemaShorthand, builtin: OutputSchemaShorthand): string[] {
  const out: string[] = [];
  try {
    collectConflicts(custom, builtin, "", out);
  } catch {
    // Best effort: report what was collected.
  }
  return out;
}
