/**
 * Portal wire types shared by the backend and the end-user portal frontend.
 *
 * The portal is the end-user surface of Palim. Its first module is human
 * tasks (HITL): work items created by background processes (e.g. a workflow
 * `humanTask` step) that a person answers by picking an outcome, optionally
 * filling a form and leaving a comment.
 *
 * The second module is workflow launchers: workflows with a `portal` trigger
 * that a person starts from the portal by filling in a form, e.g. with photos.
 *
 * The third module is submissions: what the person started, how far it is, and
 * what the workflow told them.
 *
 * Types, constants and pure helpers only, so this module is import-safe from both the
 * backend and frontends.
 *
 * @module
 */

import type { FormSpec, TaskFile } from "./forms";

/** Lifecycle status of a human task. */
export type HumanTaskStatus = "open" | "completed" | "expired" | "cancelled";

/** All human task statuses. */
export const HUMAN_TASK_STATUSES: readonly HumanTaskStatus[] = ["open", "completed", "expired", "cancelled"];

/** Source kind of tasks created by workflow runs; their source ID is the run ID. */
export const WORKFLOW_TASK_SOURCE = "workflow";

/**
 * Address of a task in the portal, which routes by the URL's hash.
 *
 * @param portalUrl - The portal's public URL without a trailing slash (`PORTAL_PUBLIC_URL`)
 * @param taskId - The task ID
 * @returns The link
 */
export function portalTaskUrl(portalUrl: string, taskId: string): string {
  return `${portalUrl}/#/tasks/${encodeURIComponent(taskId)}`;
}

/** Priority of a human task. */
export type HumanTaskPriority = "low" | "normal" | "high";

/** Visual style of an outcome button. */
export type HumanTaskOutcomeStyle = "primary" | "danger" | "default";

/** An answer a person can give to a task (rendered as a button). */
export interface HumanTaskOutcome {
  /** Stable identifier delivered to the task's source (e.g. `approve`). */
  id: string;
  /** Button label. */
  label: string;
  /** Button style (default `default`). */
  style?: HumanTaskOutcomeStyle;
  /**
   * Whether the form must be complete for this answer (default true). With
   * false, required fields and limits do not apply, e.g. for "Reject".
   */
  requiresForm?: boolean;
  /** Whether this answer needs a comment (default false; `requireComment` of the task applies to all answers). */
  requiresComment?: boolean;
}

/** The outcomes a task gets when none are declared. */
export const DEFAULT_HUMAN_TASK_OUTCOMES: readonly HumanTaskOutcome[] = [
  { id: "approve", label: "Approve", style: "primary" },
  { id: "reject", label: "Reject", style: "danger" },
];

/** A user reference as shown in the portal. */
export interface HumanTaskUserRef {
  /** User ID. */
  id: string;
  /** Login name. */
  username: string;
  /** Display name, if set. */
  displayName: string | null;
}

/** The answer recorded when a task was completed. */
export interface HumanTaskCompletion {
  /** Completion timestamp (epoch ms). */
  at: number;
  /** Who completed the task (null if the user no longer exists). */
  by: HumanTaskUserRef | null;
  /** The chosen outcome ID. */
  outcome: string;
  /** Form data (null when the task has no form). */
  data: unknown;
  /** Optional comment. */
  comment: string | null;
}

/** Kind of an audit event in a task's history. */
export type HumanTaskEventKind =
  | "created"
  | "viewed"
  | "completed"
  | "cancelled"
  | "expired"
  | "reassigned"
  | "notified"
  | "notify_failed"
  | "notify_unreachable";

/**
 * Whether a history entry is about notifying the assignees. Its `data` is
 * `{ users: string[], error?: string }` with the usernames.
 *
 * @param kind - The kind of the entry
 * @returns True for the notification kinds
 */
export function isNotificationEvent(
  kind: HumanTaskEventKind,
): kind is "notified" | "notify_failed" | "notify_unreachable" {
  return kind === "notified" || kind === "notify_failed" || kind === "notify_unreachable";
}

/** Stored as an account's channel when it wants no notifications. */
export const NOTIFY_CHANNEL_OFF = "off";

/** How an account is notified about its tasks (`GET /api/portal/notifications`). */
export interface PortalNotificationSettings {
  /** The chosen channel, {@link NOTIFY_CHANNEL_OFF}, or null for the default (any channel that reaches the account). */
  channel: string | null;
  /** The account's e-mail address (null when none is set; an administrator sets it). */
  email: string | null;
  /** The channels that are set up. */
  channels: {
    id: string;
    label: string;
    /** Whether the channel can reach the account. */
    reachable: boolean;
  }[];
}

/** One entry of a task's history. */
export interface HumanTaskHistoryEntry {
  /** Event timestamp (epoch ms). */
  at: number;
  /** Event kind. */
  kind: HumanTaskEventKind;
  /** Acting user (null for system actions such as expiry). */
  actor: HumanTaskUserRef | null;
  /** Event-specific details (e.g. the cancel reason). */
  data: Record<string, unknown> | null;
}

/** A human task as returned by the portal API. */
export interface HumanTask {
  /** Task ID. */
  id: string;
  /** Short title. */
  title: string;
  /** Markdown body (may be empty). */
  body: string;
  /** Additional key/value context shown next to the body. */
  context: Record<string, unknown> | null;
  /** The answers the person can choose from. */
  outcomes: HumanTaskOutcome[];
  /** The form to fill in (null = no form). */
  form: FormSpec | null;
  /** Whether a comment is required. */
  requireComment: boolean;
  /** Priority. */
  priority: HumanTaskPriority;
  /** Lifecycle status. */
  status: HumanTaskStatus;
  /** Due timestamp (epoch ms), if any. */
  dueAt: number | null;
  /** Creation timestamp (epoch ms). */
  createdAt: number;
  /** Last change timestamp (epoch ms). */
  updatedAt: number;
  /** Who the task is assigned to. */
  assignees: { users: HumanTaskUserRef[]; roles: string[] };
  /** Whether the viewing user may answer the task (assignees and managers). */
  canRespond: boolean;
  /**
   * Whether the task is assigned to the viewing user, directly or via a role.
   * Decides inbox membership; managers can answer tasks that are not theirs.
   */
  assignedToMe: boolean;
  /** The recorded answer (null until completed). */
  completion: HumanTaskCompletion | null;
  /**
   * What created the task. `ref` (e.g. the workflow run and step) is only
   * included for viewers who manage tasks.
   */
  source: { kind: string; ref?: Record<string, unknown> };
  /** Optimistic concurrency version, sent back when completing. */
  version: number;
}

/** A human task with its history (detail view). */
export interface HumanTaskDetail extends HumanTask {
  /** Audit history, oldest first. */
  history: HumanTaskHistoryEntry[];
}

/** Badge counts for the portal. */
export interface HumanTaskCounts {
  /** Open tasks the viewer may answer. */
  open: number;
  /** Open tasks the viewer may answer that are due within 24 hours or overdue. */
  dueSoon: number;
}

/**
 * A server-sent event on `GET /api/portal/events`. The SSE event name is the
 * `type`; the data line is this object as JSON. `ready` and the task events
 * carry the viewer's current badge counts.
 *
 * - `ready`: sent once after connecting.
 * - `task_created`: a task became visible to the viewer (new, or reassigned to them).
 * - `task_updated`: a visible task changed (answered, cancelled, expired, reassigned).
 * - `task_removed`: a task the viewer could see is no longer visible to them.
 * - `submission_changed`: something about a submission of the viewer changed (new,
 *   status, message, deleted); fetch it again.
 */
export type PortalEvent =
  | { type: "ready"; counts: HumanTaskCounts }
  | { type: "task_created"; task: HumanTask; counts: HumanTaskCounts }
  | { type: "task_updated"; task: HumanTask; counts: HumanTaskCounts }
  | { type: "task_removed"; taskId: string; counts: HumanTaskCounts }
  | { type: "submission_changed"; submissionId: string };

/**
 * A workflow the viewer may start from the portal (`GET /api/portal/workflows`).
 * Derived from a workflow's `portal` trigger.
 */
export interface PortalWorkflow {
  /** Workflow name (the launcher id). */
  name: string;
  /** Title shown in the portal; the workflow name when the trigger sets none. */
  title: string;
  /** Optional explanation shown above the form. */
  description: string | null;
  /** The form to fill in; may have no fields. */
  form: FormSpec;
  /** Identifies the form; sent back when starting, so a form changed in the meantime is noticed. */
  formHash: string;
}

/** Body of `POST /api/portal/workflows/:name/start`. */
export interface PortalWorkflowStartInput {
  /** Form data; files as references to uploads (`{ id }`). */
  data: Record<string, unknown>;
  /** The {@link PortalWorkflow.formHash} of the form that was filled in. */
  formHash: string;
  /** Key of this submission, chosen by the client. Sending it again starts nothing new. */
  clientKey: string;
}

/** Error code of a start refused because the form changed (409). */
export const PORTAL_FORM_CHANGED = "formChanged";

/** Response of `POST /api/portal/workflows/:name/start`. */
export interface PortalWorkflowStartResult {
  /** Id of the started workflow run. */
  runId: string;
  /** Id of the submission, for `GET /api/portal/submissions/:id`. */
  submissionId: string;
}

/**
 * How far a submission is, for the person who sent it:
 * - `running`: the workflow works on it
 * - `waiting_for_you`: it waits for an answer of the person who sent it
 * - `in_review`: it waits for an answer of someone else
 * - `done`: the workflow finished
 * - `failed`: the workflow failed or was cancelled
 */
export type PortalSubmissionStatus = "running" | "waiting_for_you" | "in_review" | "done" | "failed";

/** Something the viewer started from the portal (`GET /api/portal/submissions`). */
export interface PortalSubmission {
  /** Submission ID. */
  id: string;
  /** Name of the started workflow (its launcher id). */
  workflow: string;
  /** Title the workflow had when it was started. */
  title: string;
  /** Submission timestamp (epoch ms). */
  submittedAt: number;
  /** How far it is. */
  status: PortalSubmissionStatus;
}

/** What a workflow told the person who started it (a `portal-message` step). */
export interface PortalMessage {
  /** Message ID. */
  id: string;
  /** Timestamp (epoch ms). */
  at: number;
  /** Markdown text (may be empty when it has files). */
  body: string;
  /** Files, fetched from `/api/portal/submissions/:id/files/:fileId`. */
  files: TaskFile[];
}

/** A submission with its messages and the tasks it waits for (`GET /api/portal/submissions/:id`). */
export interface PortalSubmissionDetail extends PortalSubmission {
  /** The messages, oldest first. */
  messages: PortalMessage[];
  /** Open tasks of this submission the viewer has to answer, oldest first. */
  tasks: { id: string; title: string }[];
}

/** A page of submissions, newest first. */
export interface PortalSubmissionPage {
  /** The submissions. */
  submissions: PortalSubmission[];
  /** Cursor for the next page, or null when this is the last page. */
  nextCursor: string | null;
}

/** An uploaded file waiting to be submitted (`POST .../uploads`). */
export interface PortalUpload {
  /** Upload ID, submitted as `{ id }`. */
  id: string;
  /** File name. */
  name: string;
  /** Detected MIME type. */
  mimeType: string;
  /** Size in bytes. */
  size: number;
}

/** An enabled user a workflow can name as assignee. */
export interface AssignableUser {
  /** Username. */
  username: string;
  /** Display name (null when none is set). */
  displayName: string | null;
  /** Names of the roles the user holds. */
  roles: string[];
  /** Whether the user may answer tasks assigned to them. */
  canAnswer: boolean;
  /** Whether the user may start portal workflows. */
  canStart: boolean;
}

/** A role a workflow can name as assignee or as an allowed role of a portal trigger. */
export interface AssignableRole {
  /** Role name. */
  name: string;
  /** Description (null when none is set). */
  description: string | null;
  /** How many enabled users hold the role. */
  users: number;
  /** Whether at least one of them may answer tasks. */
  canAnswer: boolean;
  /** Whether at least one of them may start portal workflows. */
  canStart: boolean;
}

/** Who a workflow can name, sorted by name. */
export interface Assignables {
  /** Enabled users. */
  users: AssignableUser[];
  /** All roles. */
  roles: AssignableRole[];
}

/** Response of `GET /ext/workflows/meta/assignees`. */
export interface AssignablesResponse extends Assignables {
  /** Labels of the channels assignees are notified through (empty: nobody is notified of tasks). */
  notificationChannels: string[];
}
