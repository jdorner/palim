/**
 * Drizzle ORM schema for the portal.
 *
 * - `portal_uploads`: files uploaded for an answer that was not sent yet. The
 *   content is in `<DATA_DIR>/portal-uploads/<id>`.
 * - `portal_submissions`: what portal users started.
 *
 * @module
 */

import { index, integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

/** Uploaded files waiting to be submitted. */
export const portalUploads = sqliteTable(
  "portal_uploads",
  {
    /** Upload ID (nanoid), also the name of the stored file. */
    id: text("id").primaryKey(),
    /** ID of the user who uploaded it. */
    userId: text("user_id").notNull(),
    /** What it was uploaded for: `workflow:<name>` or `task:<id>`. */
    target: text("target").notNull(),
    /** Key of the form field. */
    field: text("field").notNull(),
    /** Safe file name. */
    name: text("name").notNull(),
    /** Detected MIME type. */
    mimeType: text("mime_type").notNull(),
    /** Size in bytes. */
    size: integer("size").notNull(),
    /** Upload timestamp (epoch ms). */
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    index("idx_portal_uploads_user").on(table.userId),
    index("idx_portal_uploads_created").on(table.createdAt),
  ],
);

/** Workflows started from the portal. */
export const portalSubmissions = sqliteTable(
  "portal_submissions",
  {
    /** Submission ID (nanoid). */
    id: text("id").primaryKey(),
    /** ID of the user who submitted it. */
    userId: text("user_id").notNull(),
    /** Name of the started workflow. */
    workflow: text("workflow").notNull(),
    /** Key the client chose for this submission; sending it again starts nothing new. */
    clientKey: text("client_key").notNull(),
    /** ID of the started run. */
    runId: text("run_id").notNull(),
    /** Submission timestamp (epoch ms). */
    submittedAt: integer("submitted_at").notNull(),
  },
  (table) => [unique("uq_portal_submissions_key").on(table.userId, table.workflow, table.clientKey)],
);
