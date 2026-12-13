/**
 * Builds the starting JSON for the "Run with payload" dialog from a trigger's
 * `outputSchema` shorthand.
 *
 * @module
 */

import type { OutputSchema, OutputSchemaShorthand, OutputSchemaShorthandValue } from "$shared/workflows";

/**
 * Returns the placeholder value for one shorthand entry: `""` for strings, `0`
 * for numbers, `false` for booleans, `[]` for arrays, `{}` for open objects,
 * `null` for `any` or an unknown hint, and nested maps recursed.
 *
 * @param value - A shorthand value
 * @returns Its placeholder
 */
function placeholder(value: OutputSchemaShorthandValue): unknown {
  if (Array.isArray(value)) return [];
  if (value !== null && typeof value === "object") return payloadSkeleton(value);
  switch (value) {
    case "string":
      return "";
    case "number":
      return 0;
    case "boolean":
      return false;
    case "object":
      return {};
    default:
      return null;
  }
}

/**
 * Builds a payload skeleton with one placeholder per declared field.
 *
 * @param schema - The trigger's `outputSchema` shorthand, when one is declared
 * @returns The skeleton object (`{}` without a schema)
 */
export function payloadSkeleton(schema: OutputSchemaShorthand | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return out;
  for (const [key, value] of Object.entries(schema)) out[key] = placeholder(value);
  return out;
}

/**
 * Returns the placeholder value for a JSON Schema node, matching
 * {@link payloadSkeleton}: `""`, `0`, `false`, `[]`, an object with one
 * placeholder per declared property, `{}` for an open object, and `null` for
 * anything else (no type, unions).
 *
 * @param node - A JSON Schema node
 * @returns Its placeholder
 */
function schemaPlaceholder(node: unknown): unknown {
  if (node === null || typeof node !== "object") return null;
  const schema = node as Record<string, unknown>;
  switch (schema.type) {
    case "string":
      return "";
    case "number":
    case "integer":
      return 0;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object": {
      const properties = schema.properties;
      if (properties === null || typeof properties !== "object") return {};
      const out: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(properties)) out[key] = schemaPlaceholder(child);
      return out;
    }
    default:
      return null;
  }
}

/**
 * Builds a payload skeleton from a trigger's effective payload schema (JSON
 * Schema, as the workflow analysis resolves it from a declared `outputSchema`,
 * a built-in trigger type, or an extension's registered trigger type).
 *
 * @param schema - The trigger's payload schema, when one is known
 * @returns The skeleton (`{}` without a schema or for a schema that is no object)
 */
export function payloadSkeletonFromSchema(schema: OutputSchema | null | undefined): unknown {
  const value = schemaPlaceholder(schema);
  return value !== null && typeof value === "object" ? value : {};
}

/** Result of parsing the dialog's text. */
export type PayloadParseResult = { ok: true; value: unknown } | { ok: false };

/**
 * Parses the dialog's JSON text. Empty text is invalid; any JSON value is accepted.
 *
 * @param text - The text the user entered
 * @returns The parsed value, or `{ ok: false }` when the text is not valid JSON
 */
export function parsePayloadText(text: string): PayloadParseResult {
  if (text.trim() === "") return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}
