/**
 * Drizzle schema for the `workflow_versions` table.
 *
 * Persists the workflow definitions that people approved or that runs were
 * started with, so both stay as they are when the workflow file changes.
 *
 * @module
 */

import { integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Workflow definition versions; what a run does with a version never changes once it is written. */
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
    /** Id of the user who approved the version last; null when nobody did, or it was taken over on update. */
    approvedBy: text("approved_by"),
    /** When the version was approved last (epoch ms); null when it never was. */
    approvedAt: integer("approved_at"),
    /** How it was approved: saved in the editor, approved from the file, taken over on update, or restored from the history. */
    origin: text("origin", { enum: ["editor", "file", "migration", "restore"] }),
  },
  (table) => [
    uniqueIndex("idx_workflow_versions_name_hash").on(table.workflowName, table.hash),
    uniqueIndex("idx_workflow_versions_name_number").on(table.workflowName, table.number),
  ],
);
