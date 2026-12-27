/**
 * Drizzle ORM schema for human tasks (HITL).
 *
 * - `hitl_tasks`: one row per task with its content, lifecycle, and answer.
 * - `hitl_task_assignees`: who may answer a task (users by ID, roles by name),
 *   normalized so "tasks visible to me" is a single indexed query.
 * - `hitl_task_events`: append-only audit history per task.
 * - `hitl_task_files`: the work-directory files a task shows (layout `files`
 *   blocks), with the hash they had when the task was created.
 * - `hitl_notifications`: notifications about tasks that are still to be sent.
 *
 * @module
 */

import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** Human tasks. */
export const hitlTasks = sqliteTable(
  "hitl_tasks",
  {
    /** Task ID (nanoid). */
    id: text("id").primaryKey(),
    /** What created the task (e.g. `workflow`). */
    sourceKind: text("source_kind").notNull(),
    /** Source-level grouping ID used for bulk cancellation (e.g. the workflow run ID). */
    sourceId: text("source_id").notNull(),
    /** JSON-encoded source reference (e.g. `{ runId, stepSlug, signalId }`). */
    sourceRef: text("source_ref").notNull(),
    /** Short title. */
    title: text("title").notNull(),
    /** Markdown body. */
    body: text("body").notNull().default(""),
    /** JSON-encoded key/value context (nullable). */
    context: text("context"),
    /** JSON-encoded outcomes array. */
    outcomes: text("outcomes").notNull(),
    /** JSON-encoded form (nullable): a `FormSpec`, or a plain JSON Schema in older rows. */
    formSchema: text("form_schema"),
    /** Whether a comment is required (0/1). */
    requireComment: integer("require_comment", { mode: "boolean" }).notNull().default(false),
    /** Priority: low, normal, high. */
    priority: text("priority").notNull().default("normal"),
    /** Status: open, completed, expired, cancelled. */
    status: text("status").notNull().default("open"),
    /** Due timestamp (epoch ms, nullable). */
    dueAt: integer("due_at"),
    /** When to announce the task as due (epoch ms); null when never, or once announced. */
    remindAt: integer("remind_at"),
    /** Whether the assignees are notified personally (0/1). */
    notify: integer("notify", { mode: "boolean" }).notNull().default(true),
    /** User ID of whoever started the work that created the task (nullable). */
    createdBy: text("created_by"),
    /** Creation timestamp (epoch ms). */
    createdAt: integer("created_at").notNull(),
    /** Last change timestamp (epoch ms). */
    updatedAt: integer("updated_at").notNull(),
    /** Completion timestamp (epoch ms, nullable). */
    completedAt: integer("completed_at"),
    /** User ID of whoever completed the task (nullable). */
    completedBy: text("completed_by"),
    /** Chosen outcome ID (nullable). */
    outcome: text("outcome"),
    /** JSON-encoded form data (nullable). */
    response: text("response"),
    /** Comment given on completion (nullable). */
    comment: text("comment"),
    /** Optimistic concurrency version, incremented on every change. */
    version: integer("version").notNull().default(1),
  },
  (table) => [
    index("idx_hitl_tasks_status").on(table.status, table.createdAt),
    index("idx_hitl_tasks_source").on(table.sourceKind, table.sourceId),
    index("idx_hitl_tasks_completed_by").on(table.completedBy),
  ],
);

/** Task assignees: a user (by ID) or a role (by name). */
export const hitlTaskAssignees = sqliteTable(
  "hitl_task_assignees",
  {
    /** FK to hitl_tasks.id. */
    taskId: text("task_id").notNull(),
    /** Assignee kind: `user` or `role`. */
    kind: text("kind").notNull(),
    /** User ID or role name. */
    value: text("value").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.taskId, table.kind, table.value] }),
    index("idx_hitl_task_assignees_lookup").on(table.kind, table.value),
  ],
);

/** Append-only audit history of tasks. */
export const hitlTaskEvents = sqliteTable(
  "hitl_task_events",
  {
    /** Auto-incrementing ID (preserves insertion order). */
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** FK to hitl_tasks.id. */
    taskId: text("task_id").notNull(),
    /** Event timestamp (epoch ms). */
    at: integer("at").notNull(),
    /** Acting user ID (null for system actions). */
    actorId: text("actor_id"),
    /** Event kind. */
    kind: text("kind").notNull(),
    /** JSON-encoded event details (nullable). */
    data: text("data"),
  },
  (table) => [index("idx_hitl_task_events_task").on(table.taskId, table.id)],
);

/** Files a task shows, fixed when the task was created. */
export const hitlTaskFiles = sqliteTable(
  "hitl_task_files",
  {
    /** FK to hitl_tasks.id. */
    taskId: text("task_id").notNull(),
    /** File ID within the task (the portal fetches the file by it). */
    id: text("id").notNull(),
    /** Path relative to the work directory. */
    path: text("path").notNull(),
    /** Display name. */
    name: text("name").notNull(),
    /** MIME type the file is served with. */
    mimeType: text("mime_type").notNull(),
    /** Size in bytes when the task was created. */
    size: integer("size").notNull(),
    /** SHA-256 (hex) of the content when the task was created. */
    sha256: text("sha256").notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.id] })],
);

/** Notifications to send; a row is deleted once it was sent or given up. */
export const hitlNotifications = sqliteTable(
  "hitl_notifications",
  {
    /** Auto-incrementing ID (keeps the order). */
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** FK to hitl_tasks.id. */
    taskId: text("task_id").notNull(),
    /** User ID of the recipient. */
    userId: text("user_id").notNull(),
    /** Why: created, reassigned, due. */
    reason: text("reason").notNull(),
    /** Failed attempts so far. */
    attempts: integer("attempts").notNull().default(0),
    /** When to try next (epoch ms). */
    nextAttemptAt: integer("next_attempt_at").notNull(),
  },
  (table) => [index("idx_hitl_notifications_next").on(table.nextAttemptAt)],
);
