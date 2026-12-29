/**
 * Drizzle schema for the `workflow_versions` table.
 *
 * Persists the workflow definitions that runs were started with, so a run
 * keeps its definition when the workflow file changes or is deleted.
 *
 * @module
 */

import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Workflow definition versions; a row never changes once written. */
export const workflowVersions = sqliteTable(
  "workflow_versions",
  {
    /** UUID version identifier. */
    id: text("id").primaryKey(),
    /** Workflow definition name. */
    workflowName: text("workflow_name").notNull(),
    /** Counts the versions of one workflow from 1; never given to another version (gaps are possible). */
    number: integer("number").notNull().default(0),
    /** Hash of the parts of the definition that affect a run (see `versionStore.ts`). */
    hash: text("hash").notNull(),
    /** JSON-encoded workflow definition. */
    definition: text("definition").notNull(),
    /** Creation timestamp (epoch ms). */
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("idx_workflow_versions_name_hash").on(table.workflowName, table.hash),
    uniqueIndex("idx_workflow_versions_name_number").on(table.workflowName, table.number),
  ],
);
