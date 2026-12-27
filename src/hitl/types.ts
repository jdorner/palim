/**
 * HITL contract types for task sources (e.g. the workflows extension).
 *
 * Self-contained on purpose: this module only uses relative imports of pure
 * type modules, so it can be re-exported through `@ext/types` (see
 * `src/extensions/publicTypes.ts`) without `@src`/`@shared` path aliases.
 *
 * @module
 */

import type { FormSpec } from "../../shared/forms";
import type { HumanTaskEventKind, HumanTaskOutcome, HumanTaskPriority, HumanTaskStatus } from "../../shared/portal";

/** Who a task is assigned to: user IDs and role names. */
export interface TaskAssignees {
  /** Assigned user IDs. */
  users: string[];
  /** Assigned role names. */
  roles: string[];
}

/** What created a task. */
export interface TaskSource {
  /** Source kind (e.g. `workflow`). */
  kind: string;
  /** Grouping ID for bulk cancellation (e.g. the workflow run ID). */
  id: string;
  /** Source-specific reference (e.g. `{ runId, stepSlug, signalId }`). */
  ref: Record<string, unknown>;
}

/** A persisted human task. */
export interface TaskRecord {
  id: string;
  source: TaskSource;
  title: string;
  body: string;
  context: Record<string, unknown> | null;
  outcomes: HumanTaskOutcome[];
  form: FormSpec | null;
  requireComment: boolean;
  /** Whether the assignees are notified personally. */
  notify: boolean;
  priority: HumanTaskPriority;
  status: HumanTaskStatus;
  dueAt: number | null;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  completedBy: string | null;
  outcome: string | null;
  response: unknown;
  comment: string | null;
  version: number;
  assignees: TaskAssignees;
}

/** An entry of a task's history. */
export interface TaskEventRecord {
  taskId: string;
  /** Timestamp (epoch ms). */
  at: number;
  /** Acting user ID (null for system actions). */
  actorId: string | null;
  kind: HumanTaskEventKind;
  /** Details, e.g. the chosen outcome or the cancel reason. */
  data: Record<string, unknown> | null;
}

/** A change notification of the HITL service. */
export interface HitlChange {
  /**
   * `created` for new tasks, `due` once when an open task reaches its
   * `remindAt` (the task itself is unchanged), `updated` for every other change.
   */
  type: "created" | "updated" | "due";
  /** The task after the change. */
  task: TaskRecord;
  /** The task before the change (`updated` only), to detect who lost visibility. */
  previous?: TaskRecord;
}

/** Input for creating a task. Users are given by username, roles by name. */
export interface CreateTaskInput {
  /** What creates the task; `id` groups tasks for bulk cancellation (e.g. a workflow run ID). */
  source: TaskSource;
  /** Short title (1-200 characters). */
  title: string;
  /** Markdown body. */
  body?: string;
  /** Additional key/value context shown next to the body. */
  context?: Record<string, unknown> | null;
  /** The answers to offer (default: approve / reject). */
  outcomes?: HumanTaskOutcome[];
  /** A form to fill in, as authored: a `FormSpec`, or a plain JSON Schema object. */
  form?: Record<string, unknown> | null;
  /** Whether a comment is required. */
  requireComment?: boolean;
  /** Priority (default `normal`). */
  priority?: HumanTaskPriority;
  /** Due timestamp (epoch ms). */
  dueAt?: number | null;
  /** When to announce the task as due if it is still open (epoch ms); omit for never. */
  remindAt?: number | null;
  /** Whether to notify the assignees personally, through the channel of their account (default true). */
  notify?: boolean;
  /** Who may answer: usernames and role names (at least one entry). */
  assignees: { users?: string[]; roles?: string[] };
  /** User ID of whoever started the work that creates the task. */
  createdBy?: string | null;
}

/** A user a workflow can name, reduced to what choosing an assignee needs. */
export interface HitlPerson {
  /** Username, as `assignees.users` names it. */
  username: string;
  /** Display name (null when none is set). */
  displayName: string | null;
  /** Names of the roles the user holds. */
  roles: string[];
  /** Whether the account is disabled; it can then neither answer nor start anything. */
  disabled: boolean;
  /** Whether the user may answer tasks assigned to them. */
  canAnswer: boolean;
  /** Whether the user may start portal workflows offered to them. */
  canStart: boolean;
}

/** A role a workflow can name. */
export interface HitlRole {
  /** Role name, as `assignees.roles` and a portal trigger's `roles` name it. */
  name: string;
  /** Description (null when none is set). */
  description: string | null;
}

/** The users and roles a workflow can name, without the built-in system account and role. */
export interface HitlPeople {
  /** All users, disabled ones included. */
  users: HitlPerson[];
  /** All roles. */
  roles: HitlRole[];
}

/** Who a notification goes to. */
export interface HitlRecipient {
  /** User ID. */
  id: string;
  /** Username. */
  username: string;
  /** Display name (null when none is set). */
  displayName: string | null;
  /** E-mail address (null when none is set). */
  email: string | null;
  /** Language of the account, e.g. `de` (null when it follows the browser). */
  locale: string | null;
}

/**
 * What to tell a recipient. It names the task but carries neither its text nor
 * its form: a channel may pass through third parties, and people read the rest
 * in the portal.
 */
export interface HitlNotification {
  /** A new task, one reassigned to the recipient, one at its due time, or a test the recipient asked for. */
  reason: "created" | "reassigned" | "due" | "test";
  /** Title of the task; null for a test. */
  title: string | null;
  priority: HumanTaskPriority;
  /** When the task is due (epoch ms), or null. */
  dueAt: number | null;
  /** Time zone to show {@link dueAt} in (IANA name). */
  timeZone: string;
  /** Link to the task in the portal; null while `PORTAL_PUBLIC_URL` is not set. */
  url: string | null;
}

/** A way to reach people personally, registered by an extension. */
export interface HitlChannel {
  /** Name shown in the account settings, e.g. `E-Mail`. */
  label: string;
  /** Whether the channel is set up, so that it can send at all. */
  isReady(): boolean;
  /** Whether it can reach this account, e.g. because it has an e-mail address. */
  canReach(recipient: HitlRecipient): boolean;
  /**
   * Sends one notification. A throw is tried again later; set `permanent: true`
   * on the error when that is pointless. The message shows up in the task's
   * history, so it must not contain credentials.
   */
  deliver(notification: HitlNotification, recipient: HitlRecipient, signal: AbortSignal): Promise<void>;
}

/** Callbacks of a task source, invoked after a task it created ends. */
export interface HitlSourceHandler {
  /** Called after a task was completed. Errors are logged, not propagated. */
  onCompleted?(task: TaskRecord): void | Promise<void>;
  /** Called after a task was cancelled by a manager. Errors are logged, not propagated. */
  onCancelled?(task: TaskRecord, reason: string | null): void | Promise<void>;
}

/** The HITL operations available to core extensions via `ctx.internal.hitl`. */
export interface HitlApi {
  /**
   * Looks up and fixes the files a form's layout shows (`files` blocks). A
   * form with such blocks must pass through here before `createTask`; pass
   * the returned form on.
   *
   * @throws Error with a `status` of 400 when a file cannot be shown
   */
  prepareTaskForm(form: Record<string, unknown> | null): Promise<Record<string, unknown> | null>;
  /**
   * Creates a task.
   *
   * @throws Error with a `status` of 400 for invalid input or unknown assignees
   */
  createTask(input: CreateTaskInput): TaskRecord;
  /** Cancels all open tasks of a source without calling it back; returns the count. */
  cancelBySource(kind: string, sourceId: string, reason?: string | null): number;
  /** Marks an open task as expired; returns false if it was not open. */
  expireTask(id: string): boolean;
  /** Lists the open tasks of a source. */
  listOpenBySource(kind: string, sourceId: string): TaskRecord[];
  /** Lists all tasks of a source in any status, oldest first. */
  listBySource(kind: string, sourceId: string): TaskRecord[];
  /** Lists a task's history, oldest first (no visibility checks). */
  listEvents(taskId: string): TaskEventRecord[];
  /** Subscribes to task changes; the listener runs synchronously. Returns a function that unsubscribes. */
  subscribe(listener: (change: HitlChange) => void): () => void;
  /** Returns a task by ID (no visibility checks). */
  getRecord(id: string): TaskRecord | null;
  /** Describes a user for display (null if unknown). */
  describeUser(id: string): { id: string; username: string; displayName: string | null } | null;
  /** Whether any assignee of a task is enabled and may answer it right now. */
  anyAssigneeCanAnswer(task: TaskRecord): boolean;
  /** Lists the users and roles a task or a portal trigger can name. */
  listPeople(): HitlPeople;
  /** Registers the callbacks for a source kind; returns a function that unregisters them. */
  registerSourceHandler(kind: string, handler: HitlSourceHandler): () => void;
  /**
   * Registers a channel that notifies people about their tasks; returns a
   * function that unregisters it (call it in `shutdown()`).
   */
  registerChannel(id: string, channel: HitlChannel): () => void;
  /** Labels of the notification channels that are set up (empty: nobody is notified of tasks). */
  notificationChannels(): string[];
}
