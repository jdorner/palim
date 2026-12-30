/**
 * Drizzle schema for the `workflow_bindings` table.
 *
 * Holds what people decided about a workflow. It is kept in the database and
 * not in the workflow file, because the agent sandbox can write that file.
 *
 * @module
 */

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** One row per workflow somebody approved or switched on, or that was renamed (see `approvalStore.ts`). */
export const workflowBindings = sqliteTable("workflow_bindings", {
  /** Workflow definition name. */
  workflowName: text("workflow_name").primaryKey(),
  /** The approved `workflow_versions` row; null while no version is approved. */
  approvedVersionId: text("approved_version_id"),
  /** Whether triggers, other workflows, and the portal may start the workflow. */
  autoStart: integer("auto_start", { mode: "boolean" }).notNull().default(false),
  /** The workflow's name before it was renamed, until somebody approves it under the new one (see `workflowRenames.ts`). */
  renamedFrom: text("renamed_from"),
});
