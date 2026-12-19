/**
 * Drizzle schema for the `workflow_webhook_calls` table.
 *
 * Links a run to the webhook call it may answer, so the answer can be fetched
 * after the call stopped waiting, also after a restart.
 *
 * @module
 */

import { index, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** One row per run that was started by a webhook call and may answer it. */
export const workflowWebhookCalls = sqliteTable(
  "workflow_webhook_calls",
  {
    /** The run. */
    runId: text("run_id").primaryKey(),
    /** SHA-256 of the call's token, so the database does not hold usable tokens. */
    callId: text("call_id").notNull(),
    /** JSON-encoded answer; set on the run that answered first, null otherwise. */
    response: text("response"),
  },
  (table) => [index("idx_workflow_webhook_calls_call").on(table.callId)],
);
