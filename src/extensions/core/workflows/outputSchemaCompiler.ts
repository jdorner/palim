/**
 * Output_Schema_Compiler: converts the legacy Type_Hint_Shorthand authoring
 * format into canonical JSON Schema (the shared `OutputSchema` shape).
 *
 * This module is pure and dependency-free at runtime: it takes a shorthand map
 * (or a trigger's resolved shorthand) and produces a plain JSON Schema record.
 * It never throws - per-property failures are isolated so the workflow load is
 * never blocked - and it reports unrecognized type hints through an optional
 * best-effort warning sink.
 *
 * Note: the produced value is a plain JSON Schema record
 * (`OutputSchema = Record<string, unknown>`), NOT a TypeBox schema.
 */

// Relative, alias-free imports: this module is re-exported through `@ext/sdk`,
// whose closure must resolve without `@src`/`@shared` aliases (see ../../sdk).
import type { OutputSchema, OutputSchemaShorthand, OutputSchemaShorthandValue } from "../../../../shared/workflows";
import { BUILTIN_TRIGGER_SCHEMAS } from "./triggerSchemas";

/**
 * Recognized leaf type-hint strings and their JSON Schema `type` mapping.
 *
 * Besides these, `"date"` compiles to a `YYYY-MM-DD` string, `"object"` to an
 * open object and `"any"` to an unconstrained node. Any other leaf string is
 * treated as unrecognized and compiled to an unconstrained JSON Schema node
 * with a warning.
 */
const RECOGNIZED_LEAF_TYPES = new Set(["string", "number", "boolean"]);

/** Type names of JSON Schema; a `type` key with one of them marks a JSON Schema node. */
const JSON_SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

/**
 * Keys of JSON Schema (and the misread `hint`) that a shorthand map made of
 * only these, `type` included, is taken to be written as JSON Schema.
 */
const JSON_SCHEMA_KEYS = new Set([
  "type",
  "format",
  "hint",
  "title",
  "description",
  "enum",
  "const",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "default",
  "examples",
  "nullable",
  "pattern",
  "minimum",
  "maximum",
  "minLength",
  "maxLength",
  "minItems",
  "maxItems",
]);

/**
 * Compiles a single shorthand value (leaf type-hint string, nested map, or
 * one-element item array) into a canonical JSON Schema node.
 *
 * Best effort: any failure to build a nested node is isolated by the caller, so
 * this helper focuses on the mapping rules. Unrecognized leaf strings produce an
 * unconstrained node and record a warning via the sink.
 *
 * @param key - The property name being compiled (used for warning messages)
 * @param value - The shorthand value: a type-hint string, a nested shorthand map, or `[item]`
 * @param sink - Optional best-effort warning sink for unrecognized type hints
 * @returns A JSON Schema node describing the value
 */
function compileValue(key: string, value: OutputSchemaShorthandValue, sink?: (message: string) => void): OutputSchema {
  if (typeof value === "string") {
    if (RECOGNIZED_LEAF_TYPES.has(value)) {
      return { type: value };
    }
    if (value === "object") {
      // Open object: any key below it resolves.
      return { type: "object", additionalProperties: true };
    }
    if (value === "any") {
      return {};
    }
    if (value === "date") {
      return { type: "string", format: "date" };
    }
    // Unrecognized leaf: unconstrained node plus a best-effort warning.
    invokeSink(
      sink,
      `Unrecognized output schema type hint "${value}" for property "${key}"; treating as unconstrained.`,
    );
    return {};
  }
  if (Array.isArray(value)) {
    // `[item]`: an array whose elements are described by the single entry.
    return { type: "array", items: value.length > 0 ? compileValue(key, value[0]!, sink) : {} };
  }
  // Nested shorthand map: compile recursively, preserving the hierarchy.
  return compileOutputSchema(value, sink);
}

/**
 * Invokes the warning sink without ever propagating an exception.
 *
 * @param sink - Optional warning sink
 * @param message - The warning message to record
 */
function invokeSink(sink: ((message: string) => void) | undefined, message: string): void {
  if (!sink) {
    return;
  }
  try {
    sink(message);
  } catch {
    // Swallow sink failures: recording a warning must never block the load.
  }
}

/**
 * Compiles a Type_Hint_Shorthand output schema into canonical JSON Schema.
 *
 * Mapping rules:
 * - `"string"`  -> `{ type: "string" }`
 * - `"number"`  -> `{ type: "number" }`
 * - `"boolean"` -> `{ type: "boolean" }`
 * - `"date"`    -> `{ type: "string", format: "date" }` (`YYYY-MM-DD`)
 * - `"object"`  -> `{ type: "object", additionalProperties: true }` (open object)
 * - `"any"`     -> `{}` (unconstrained, no warning)
 * - `[item]`    -> `{ type: "array", items: <compiled item> }`
 * - nested map  -> `{ type: "object", properties: { ...recursively compiled... } }`
 *   with the property hierarchy preserved exactly (same keys, same nesting depth).
 * - unrecognized leaf string -> `{}` (unconstrained node) plus a Template_Warning
 *   recorded through the sink.
 *
 * The top-level result is always an object node
 * (`{ type: "object", properties: { ... } }`).
 *
 * Never throws: each property build and each sink invocation is wrapped so a
 * failure to build a node or to invoke the sink still returns a usable (possibly
 * partial) schema and processing continues with the remaining properties.
 *
 * @param shorthand - The hand-authored type-hint map from JSON5
 * @param sink - Optional best-effort warning sink invoked for unrecognized type hints
 * @returns A canonical JSON Schema object describing the same property hierarchy
 */
export function compileOutputSchema(shorthand: OutputSchemaShorthand, sink?: (message: string) => void): OutputSchema {
  const properties: Record<string, OutputSchema> = {};

  for (const key of Object.keys(shorthand ?? {})) {
    try {
      properties[key] = compileValue(key, shorthand[key]!, sink);
    } catch {
      // Isolate per-property failures: skip this property, keep the rest.
    }
  }

  return { type: "object", properties };
}

/**
 * Tells whether a shorthand map is really a JSON Schema node, such as
 * `{ type: "string", format: "date" }` where the shorthand is `"date"`: it has
 * a `type` naming a JSON Schema type and at least one other key, and all its
 * keys are JSON Schema keys. A map with `type` alone stays a nested map, since
 * a field may well be called `type`.
 *
 * @param map - A shorthand map
 * @returns Whether the map looks like JSON Schema
 */
function looksLikeJsonSchema(map: Record<string, unknown>): boolean {
  const keys = Object.keys(map);
  return (
    keys.length > 1 &&
    typeof map.type === "string" &&
    JSON_SCHEMA_TYPES.has(map.type) &&
    keys.every((key) => JSON_SCHEMA_KEYS.has(key))
  );
}

/**
 * Finds the places where an output schema is written as JSON Schema instead of
 * the shorthand. Such a schema compiles without error, but means something
 * else: `{ date: { type: "string", hint: "any" } }` asks for an object with the
 * fields `type` and `hint`, so every answer fails at run time.
 *
 * @param shorthand - The hand-authored output schema
 * @returns One message per place, naming the path (`"date"`, `"lines[]"`, or the whole schema)
 */
export function findJsonSchemaStyle(shorthand: unknown): string[] {
  const problems: string[] = [];
  const visit = (value: unknown, path: string): void => {
    if (Array.isArray(value)) {
      if (value.length > 0) visit(value[0], `${path}[]`);
      return;
    }
    if (value === null || typeof value !== "object") return;
    const map = value as Record<string, unknown>;
    if (looksLikeJsonSchema(map)) {
      const where = path ? `"${path}"` : "The outputSchema";
      problems.push(
        `${where} is written as JSON Schema (${JSON.stringify(map)}), but outputSchema uses type hints: write ` +
          `"string", "number", "boolean", "date" (YYYY-MM-DD), "object", "any" (may be empty), a nested map, or [item], e.g. { date: "date", total: "number" }`,
      );
      return;
    }
    for (const [key, child] of Object.entries(map)) visit(child, path ? `${path}.${key}` : key);
  };
  visit(shorthand, "");
  return problems;
}

/**
 * Resolves a trigger's effective output schema as canonical JSON Schema.
 *
 * Precedence: an explicit user-defined shorthand wins over the built-in default
 * for the trigger type, which wins over the schema an extension registered for
 * its trigger type. A shorthand is compiled to JSON Schema; the registered
 * schema already is one. If none is available, returns `null`.
 *
 * Never throws: compilation is delegated to {@link compileOutputSchema}, which is
 * itself non-throwing and reports unrecognized hints via the sink.
 *
 * @param triggerType - The trigger type (e.g. "filewatcher", "schedule", "webhook", "manual")
 * @param explicitShorthand - User-defined shorthand from the workflow definition, if any
 * @param sink - Optional best-effort warning sink forwarded to the compiler
 * @param registeredSchema - JSON Schema an extension registered for the trigger type, if any
 * @returns The resolved canonical JSON Schema, or `null` when no schema is available
 */
export function resolveTriggerOutputSchemaJson(
  triggerType: string,
  explicitShorthand: OutputSchemaShorthand | undefined,
  sink?: (message: string) => void,
  registeredSchema?: OutputSchema,
): OutputSchema | null {
  const chosen = explicitShorthand ?? BUILTIN_TRIGGER_SCHEMAS[triggerType];
  if (!chosen) {
    return registeredSchema ?? null;
  }
  return compileOutputSchema(chosen, sink);
}
