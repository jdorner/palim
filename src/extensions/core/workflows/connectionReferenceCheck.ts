/**
 * Cross-reference scan for connection usage in DAG workflow definitions.
 *
 * A step uses a connection by naming it in its `connection` config field
 * (e.g. `http-request` with `connection: "github-api"`). Used by the
 * connections page ("used by") and before deleting a connection.
 *
 * @module
 */

import type { DagWorkflowDefinition } from "./schemas";

/** A workflow step that uses a connection. */
export interface ConnectionUsage {
  /** Workflow name. */
  workflow: string;
  /** Slug of the step that names the connection. */
  step: string;
}

/**
 * Find the steps of workflow definitions that use a connection.
 *
 * @param definitions - The loaded DAG workflow definitions to scan
 * @param name - The connection name to look for
 * @returns One entry per step whose `connection` field equals the name, in definition order
 */
export function findConnectionUsages(definitions: Iterable<DagWorkflowDefinition>, name: string): ConnectionUsage[] {
  const usages: ConnectionUsage[] = [];
  for (const definition of definitions) {
    for (const [slug, step] of Object.entries(definition.steps)) {
      const value = Object.hasOwn(step, "connection") ? (step as { connection?: unknown }).connection : undefined;
      if (value === name) usages.push({ workflow: definition.name, step: slug });
    }
  }
  return usages;
}
