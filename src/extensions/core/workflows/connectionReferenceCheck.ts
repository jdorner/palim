/**
 * Connection references in DAG workflow definitions.
 *
 * A step uses a connection by naming it in a config field whose schema carries
 * the `connection: { capabilities }` annotation (built with `connectionField()`,
 * e.g. the `connection` field of `http-request`). This module finds those
 * fields, lists the steps that use a connection (connections page "used by",
 * delete guard), and warns about references that will fail at run time.
 *
 * @module
 */

import {
  CONNECTION_NAME_PATTERN,
  type ConnectionInfo,
  connectionFieldOf,
  missingCapabilities,
} from "@shared/connections";
import { matchesPattern, workflowConsumer } from "@shared/consumers";
import type { TSchema } from "@sinclair/typebox";
import type { TemplateWarning } from "./dagTemplateValidation";
import type { DagWorkflowDefinition } from "./schemas";

/** A workflow step that uses a connection. */
export interface ConnectionUsage {
  /** Workflow name. */
  workflow: string;
  /** Slug of the step that names the connection. */
  step: string;
}

/** A config field of a step type that names a connection. */
export interface ConnectionFieldRef {
  /** Field key in the step config. */
  field: string;
  /** Capabilities the connection must have. */
  capabilities: string[];
}

/** Returns the config schema of a step type, or undefined when it is unknown. */
export type StepSchemaLookup = (type: string) => TSchema | Record<string, unknown> | undefined;

/** Connection names are plain names; anything else (e.g. a template) is left to the schema check. */
const NAME_RE = new RegExp(CONNECTION_NAME_PATTERN);

/**
 * The top-level config fields of a step schema that name a connection.
 *
 * @param schema - The step type's config schema, or undefined
 * @returns One entry per annotated field, in schema order
 */
export function connectionFieldsOf(schema: TSchema | Record<string, unknown> | undefined): ConnectionFieldRef[] {
  const properties = (schema as { properties?: unknown } | undefined)?.properties;
  if (!properties || typeof properties !== "object") return [];
  const fields: ConnectionFieldRef[] = [];
  for (const [field, prop] of Object.entries(properties as Record<string, unknown>)) {
    const annotation = connectionFieldOf(prop);
    if (annotation) fields.push({ field, capabilities: annotation.capabilities });
  }
  return fields;
}

/**
 * The connection names a step's config refers to, with the field and the
 * capabilities the field asks for.
 *
 * @param step - The step definition
 * @param stepSchema - Config schema lookup of the step types
 * @returns One entry per annotated field holding a connection name
 */
function connectionRefsOf(
  step: Record<string, unknown>,
  stepSchema: StepSchemaLookup,
): Array<ConnectionFieldRef & { name: string }> {
  const type = typeof step.type === "string" ? step.type : "";
  const refs: Array<ConnectionFieldRef & { name: string }> = [];
  for (const ref of connectionFieldsOf(stepSchema(type))) {
    const value = Object.hasOwn(step, ref.field) ? step[ref.field] : undefined;
    if (typeof value === "string" && NAME_RE.test(value)) refs.push({ ...ref, name: value });
  }
  return refs;
}

/**
 * Find the steps of workflow definitions that use a connection.
 *
 * @param definitions - The loaded DAG workflow definitions to scan
 * @param name - The connection name to look for
 * @param stepSchema - Config schema lookup of the step types. A step whose type is
 *   unknown (extension disabled) is matched by a field named `connection`.
 * @returns One entry per step that names the connection, in definition order
 */
export function findConnectionUsages(
  definitions: Iterable<DagWorkflowDefinition>,
  name: string,
  stepSchema: StepSchemaLookup = () => undefined,
): ConnectionUsage[] {
  const usages: ConnectionUsage[] = [];
  for (const definition of definitions) {
    for (const [slug, step] of Object.entries(definition.steps)) {
      const record = step as unknown as Record<string, unknown>;
      const schema = stepSchema(step.type);
      const names = schema
        ? connectionRefsOf(record, () => schema).map((r) => r.name)
        : [Object.hasOwn(record, "connection") ? record.connection : undefined];
      if (names.includes(name)) usages.push({ workflow: definition.name, step: slug });
    }
  }
  return usages;
}

/**
 * Warns about connection references that will fail when the step runs: the
 * connection does not exist, its type is not available, it lacks a capability
 * the field asks for, or its consumers do not allow the workflow.
 *
 * @param definition - The workflow definition
 * @param stepSchema - Config schema lookup of the step types
 * @param getConnection - Looks up a connection (without secrets), or null when there is none
 * @returns One warning per failing reference, on the step's field
 */
export function getConnectionWarnings(
  definition: DagWorkflowDefinition,
  stepSchema: StepSchemaLookup,
  getConnection: (name: string) => ConnectionInfo | null,
): TemplateWarning[] {
  const consumer = workflowConsumer(definition.name);
  const warnings: TemplateWarning[] = [];
  for (const [slug, step] of Object.entries(definition.steps)) {
    for (const ref of connectionRefsOf(step as unknown as Record<string, unknown>, stepSchema)) {
      const warn = (message: string, extra: Partial<TemplateWarning> = {}) =>
        warnings.push({ stepSlug: slug, field: ref.field, message, ...extra });
      const connection = getConnection(ref.name);
      if (!connection) {
        warn(`Connection "${ref.name}" does not exist (set it up on the Connections page)`);
        continue;
      }
      if (!connection.typeAvailable) {
        warn(`Connection "${ref.name}" has type "${connection.type}", which is not available (extension disabled)`);
        continue;
      }
      const missing = missingCapabilities(connection.capabilities, ref.capabilities);
      if (missing.length > 0) {
        warn(`Connection "${ref.name}" (type ${connection.type}) cannot be used here: it lacks ${missing.join(", ")}`);
        continue;
      }
      if (!connection.consumers.some((pattern) => matchesPattern(consumer, pattern))) {
        warn(
          `Connection "${ref.name}" does not allow this workflow: add "${consumer}" to its consumers on the Connections page`,
          { allowConsumer: { connection: ref.name, consumer } },
        );
      }
    }
  }
  return warnings;
}
