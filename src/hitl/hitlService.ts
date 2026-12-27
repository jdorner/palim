/**
 * Human task (HITL) service.
 *
 * Creates tasks on behalf of a source (v1: workflow `humanTask` steps),
 * decides who may see and answer them, records answers, and hands the answer
 * back to the source through a registered {@link HitlSourceHandler}.
 *
 * The service knows nothing about HTTP or the auth subsystem: callers describe
 * the acting user as a {@link HitlViewer}, and user/role lookups go through an
 * injected {@link HitlDirectory}. Failures are thrown as {@link HitlError} with
 * an HTTP-style status so routes can map them directly.
 *
 * Visibility: a user sees a task if it is assigned to them (directly or via
 * one of their roles), if they completed it, or if they manage tasks. Only
 * assignees and managers may answer.
 *
 * @module
 */

import {
  checkForm,
  evaluateForm,
  type FormError,
  type FormSpec,
  formFields,
  isFileField,
  isVersionedForm,
  normalizeForm,
  readFileEntries,
  settleLayout,
  type TaskFile,
  walkLayout,
} from "@shared/forms";
import {
  DEFAULT_HUMAN_TASK_OUTCOMES,
  type HumanTask,
  type HumanTaskCounts,
  type HumanTaskDetail,
  type HumanTaskStatus,
  type HumanTaskUserRef,
  isNotificationEvent,
} from "@shared/portal";
import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import createLogger from "logging";
import { nanoid } from "nanoid";
import { TASK_FILE_PROBLEMS, type TaskFileRecord, type TaskFileSource } from "./taskFiles";
import { type TaskAssignees, type TaskRecord, TaskStore, type TaskVisibility } from "./taskStore";
import type { CreateTaskInput, HitlChange, HitlPeople, HitlSourceHandler, TaskEventRecord } from "./types";

export type { CreateTaskInput, HitlChange, HitlSourceHandler } from "./types";

const log = createLogger("HitlService");

/** Window for the "due soon" count. */
const DUE_SOON_MS = 24 * 60 * 60 * 1000;

/** Longest delay `setTimeout` supports; a later reminder is re-armed on the way. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Pause before reminders are checked again after an error. */
const REMINDER_RETRY_MS = 60 * 1000;

/** The user acting on tasks. */
export interface HitlViewer {
  /** User ID. */
  userId: string;
  /** Role names the user holds. */
  roleNames: string[];
  /** Whether the user manages tasks (sees and may answer all, cancels, reassigns). */
  canManage: boolean;
}

/** User and role lookups the service needs. */
export interface HitlDirectory {
  /** Resolves a username to a user ID (null if unknown). */
  findUserIdByUsername(username: string): string | null;
  /** Whether a role with this name exists. */
  roleExists(name: string): boolean;
  /** Describes a user for display (null if unknown). */
  describeUser(id: string): HumanTaskUserRef | null;
  /** Whether at least one of the assigned users and role holders is enabled and may answer tasks. */
  anyCanAnswer(assignees: TaskAssignees): boolean;
  /** Lists the users and roles that can be named as assignees. */
  listPeople(): HitlPeople;
}

/** Error with an HTTP-style status. */
export class HitlError extends Error {
  /**
   * @param status - 400 invalid input, 403 not allowed, 404 not found/visible, 409 conflict, 422 invalid answer
   * @param message - Human-readable reason
   * @param details - Refused form values
   */
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 422,
    message: string,
    readonly details?: FormError[],
  ) {
    super(message);
    this.name = "HitlError";
  }
}

/** Outcome ID pattern. */
const OUTCOME_ID_PATTERN = "^[a-z][a-z0-9_-]*$";

/** Input schema of {@link HitlService.createTask}. */
const CreateTaskInputSchema = Type.Object(
  {
    source: Type.Object({
      kind: Type.String({ minLength: 1, maxLength: 64 }),
      id: Type.String({ minLength: 1, maxLength: 256 }),
      ref: Type.Record(Type.String(), Type.Unknown()),
    }),
    title: Type.String({ minLength: 1, maxLength: 200 }),
    body: Type.Optional(Type.String({ maxLength: 20_000 })),
    context: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()])),
    outcomes: Type.Optional(
      Type.Array(
        Type.Object(
          {
            id: Type.String({ minLength: 1, maxLength: 64, pattern: OUTCOME_ID_PATTERN }),
            label: Type.String({ minLength: 1, maxLength: 64 }),
            style: Type.Optional(
              Type.Union([Type.Literal("primary"), Type.Literal("danger"), Type.Literal("default")]),
            ),
            requiresForm: Type.Optional(Type.Boolean()),
            requiresComment: Type.Optional(Type.Boolean()),
          },
          { additionalProperties: false },
        ),
        { minItems: 1, maxItems: 10 },
      ),
    ),
    form: Type.Optional(Type.Union([Type.Record(Type.String(), Type.Unknown()), Type.Null()])),
    requireComment: Type.Optional(Type.Boolean()),
    priority: Type.Optional(Type.Union([Type.Literal("low"), Type.Literal("normal"), Type.Literal("high")])),
    dueAt: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
    remindAt: Type.Optional(Type.Union([Type.Integer({ minimum: 0 }), Type.Null()])),
    notify: Type.Optional(Type.Boolean()),
    assignees: Type.Object({
      users: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 50 })),
      roles: Type.Optional(Type.Array(Type.String({ minLength: 1 }), { maxItems: 50 })),
    }),
    createdBy: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  },
  { additionalProperties: false },
);

// The runtime schema must accept exactly the contract type.
type _SchemaMatchesInput =
  Static<typeof CreateTaskInputSchema> extends CreateTaskInput
    ? CreateTaskInput extends Static<typeof CreateTaskInputSchema>
      ? true
      : never
    : never;
const _schemaMatchesInput: _SchemaMatchesInput = true;
void _schemaMatchesInput;

/** An answer to a task. */
export interface CompleteTaskInput {
  /** The chosen outcome ID. */
  outcome: string;
  /** Form data (required when the task has a form). */
  data?: unknown;
  /** Comment (required when the task requires one). */
  comment?: string | null;
  /** The version the user answered; a changed task is rejected with 409. Omit to skip the check. */
  version?: number;
}

/** Which tasks to list. */
export interface ListTasksOptions {
  /** `mine` (assigned to or completed by the viewer, default), `completed` (completed by the viewer), or `all` (managers). */
  scope?: "mine" | "completed" | "all";
  /** Only tasks with this status. */
  status?: HumanTaskStatus;
  /** Page size (default 50, max 200). */
  limit?: number;
  /** Cursor from a previous page's `nextCursor`. */
  cursor?: string;
}

/** A page of tasks. */
export interface TaskPage {
  /** The tasks, newest first. */
  tasks: HumanTask[];
  /** Cursor for the next page, or null when this is the last page. */
  nextCursor: string | null;
}

/** Dependencies of {@link createHitlService}. */
export interface HitlServiceDeps {
  /** Task persistence. */
  store: TaskStore;
  /** User and role lookups. */
  directory: HitlDirectory;
  /** Uploaded files of answers; without it, forms with files cannot be answered. */
  uploads?: TaskUploads;
  /** Files of the work directory that tasks show; without it, forms with `files` blocks are refused. */
  files?: TaskFileSource;
  /** Clock (injectable for tests). */
  now?: () => number;
}

/** Turns the file references of an answer into files (implemented by the portal's upload store). */
export interface TaskUploads {
  /**
   * Copies the files of an answer to where the task's source can read them.
   *
   * @returns The data with file objects, or the references that are not valid
   */
  resolve(
    userId: string,
    target: { kind: "task"; id: string },
    form: FormSpec,
    data: Record<string, unknown>,
  ): Promise<
    | { ok: false; errors: FormError[] }
    | {
        ok: true;
        data: Record<string, unknown>;
        /** The answer was accepted: drop the uploads. */
        commit(): Promise<void>;
        /** The answer was refused: drop the copies. */
        rollback(): Promise<void>;
      }
  >;
}

/** Encodes a keyset cursor. */
function encodeCursor(task: TaskRecord): string {
  return `${task.createdAt}.${task.id}`;
}

/** Decodes a keyset cursor (throws 400 on garbage). */
function decodeCursor(cursor: string): { createdAt: number; id: string } {
  const dot = cursor.indexOf(".");
  const createdAt = Number(cursor.slice(0, dot));
  const id = cursor.slice(dot + 1);
  if (dot <= 0 || !Number.isSafeInteger(createdAt) || id.length === 0) {
    throw new HitlError(400, "Invalid cursor");
  }
  return { createdAt, id };
}

/** Whether a form's layout has a `files` block. */
function hasFilesBlock(form: unknown): boolean {
  let found = false;
  const layout = form && typeof form === "object" ? (form as { layout?: unknown }).layout : undefined;
  walkLayout(layout, (item) => {
    if ((item as { type?: unknown } | null)?.type === "files") found = true;
  });
  return found;
}

/** Applies an async change to every block of a layout, depth first; `path` names the block. */
async function mapLayout(
  items: unknown,
  path: string,
  change: (block: Record<string, unknown>, path: string) => Promise<Record<string, unknown>>,
): Promise<unknown> {
  if (!Array.isArray(items)) return items;
  const out: unknown[] = [];
  for (const [i, item] of items.entries()) {
    const at = `${path}[${i}]`;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      out.push(item);
      continue;
    }
    let block = item as Record<string, unknown>;
    if (block.type === "group") block = { ...block, items: await mapLayout(block.items, `${at}.items`, change) };
    if (block.type === "columns" && Array.isArray(block.items)) {
      const columns: unknown[] = [];
      for (const [c, column] of block.items.entries())
        columns.push(await mapLayout(column, `${at}.items[${c}]`, change));
      block = { ...block, items: columns };
    }
    out.push(await change(block, at));
  }
  return out;
}

/** A form after {@link HitlService.prepareTaskForm}: the form as given and the files it shows. */
interface PreparedForm {
  /** The form before its files were looked up (what `checkForm` checks). */
  original: Record<string, unknown>;
  /** The files. */
  files: TaskFileRecord[];
}

/**
 * Creates the HITL service.
 *
 * @param deps - Store, directory, and clock
 * @returns The service
 */
export function createHitlService(deps: HitlServiceDeps) {
  const { store, directory } = deps;
  const now = deps.now ?? Date.now;
  const sourceHandlers = new Map<string, HitlSourceHandler>();
  const listeners = new Set<(change: HitlChange) => void>();
  /** Forms returned by `prepareTaskForm`, until a task is created with them. */
  const prepared = new WeakMap<object, PreparedForm>();

  /** Notifies change listeners; a throwing listener does not affect others. */
  function notify(change: HitlChange): void {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (err) {
        log.error("HITL change listener failed:", err);
      }
    }
  }

  /** Timer for the next reminder; null while stopped or when none is pending. */
  let reminderTimer: ReturnType<typeof setTimeout> | null = null;
  let remindersRunning = false;

  /** Arms the timer for the next pending reminder, if reminders are running. */
  function armReminders(): void {
    if (reminderTimer) clearTimeout(reminderTimer);
    reminderTimer = null;
    if (!remindersRunning) return;
    const next = store.nextReminderAt();
    if (next === null) return;
    reminderTimer = setTimeout(announceDue, Math.min(Math.max(next - now(), 0), MAX_TIMER_MS));
  }

  /** Announces the tasks that have become due and waits for the next one. */
  function announceDue(): void {
    try {
      for (const task of store.claimDueReminders(now())) notify({ type: "due", task });
      armReminders();
    } catch (err) {
      log.error("Announcing due tasks failed:", err);
      reminderTimer = setTimeout(announceDue, REMINDER_RETRY_MS);
    }
  }

  /** Runs a source callback, logging failures. */
  async function callSource(
    task: TaskRecord,
    pick: (handler: HitlSourceHandler) => (() => void | Promise<void>) | undefined,
  ): Promise<void> {
    const handler = sourceHandlers.get(task.source.kind);
    if (!handler) {
      log.warn(`No HITL source handler registered for "${task.source.kind}" (task ${task.id})`);
      return;
    }
    const callback = pick(handler);
    if (!callback) return;
    try {
      await callback();
    } catch (err) {
      log.error(`HITL source handler "${task.source.kind}" failed for task ${task.id}:`, err);
    }
  }

  /** Visibility restriction for store queries. */
  function visibility(viewer: HitlViewer): TaskVisibility {
    return { userId: viewer.userId, roleNames: viewer.roleNames };
  }

  /** Whether the viewer may answer a task. */
  function canRespond(task: TaskRecord, viewer: HitlViewer): boolean {
    return viewer.canManage || TaskStore.isAssignee(task, visibility(viewer));
  }

  /** Whether the viewer may see a task. */
  function canSee(task: TaskRecord, viewer: HitlViewer): boolean {
    return canRespond(task, viewer) || task.completedBy === viewer.userId;
  }

  /** Loads a task the viewer may see, or throws 404. */
  function loadVisible(id: string, viewer: HitlViewer): TaskRecord {
    const task = store.get(id);
    // Not visible looks exactly like not found, so task IDs leak nothing.
    if (!task || !canSee(task, viewer)) throw new HitlError(404, "Task not found");
    return task;
  }

  /** Throws 403 unless the viewer manages tasks. */
  function requireManager(viewer: HitlViewer): void {
    if (!viewer.canManage) throw new HitlError(403, "Managing tasks requires the hitl:manage permission");
  }

  /** Resolves usernames and validates role names. */
  function resolveAssignees(input: { users?: string[]; roles?: string[] }): TaskAssignees {
    const users: string[] = [];
    const unknownUsers: string[] = [];
    for (const username of input.users ?? []) {
      const id = directory.findUserIdByUsername(username);
      if (id) users.push(id);
      else unknownUsers.push(username);
    }
    const roles = [...new Set(input.roles ?? [])];
    const unknownRoles = roles.filter((r) => !directory.roleExists(r));
    if (unknownUsers.length > 0 || unknownRoles.length > 0) {
      const parts = [
        unknownUsers.length > 0 ? `unknown user(s): ${unknownUsers.join(", ")}` : "",
        unknownRoles.length > 0 ? `unknown role(s): ${unknownRoles.join(", ")}` : "",
      ].filter(Boolean);
      throw new HitlError(400, `Invalid assignees - ${parts.join("; ")}`);
    }
    if (users.length === 0 && roles.length === 0) {
      throw new HitlError(400, "A task needs at least one assignee (user or role)");
    }
    return { users: [...new Set(users)], roles };
  }

  /** Describes a user, tolerating deleted users. */
  function userRef(id: string | null): HumanTaskUserRef | null {
    return id ? directory.describeUser(id) : null;
  }

  /** Converts a record to the wire shape for a viewer. */
  function toView(task: TaskRecord, viewer: HitlViewer): HumanTask {
    return {
      id: task.id,
      title: task.title,
      body: task.body,
      context: task.context,
      outcomes: task.outcomes,
      form: task.form,
      requireComment: task.requireComment,
      priority: task.priority,
      status: task.status,
      dueAt: task.dueAt,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      assignees: {
        users: task.assignees.users.map(userRef).filter((u): u is HumanTaskUserRef => u !== null),
        roles: task.assignees.roles,
      },
      canRespond: task.status === "open" && canRespond(task, viewer),
      assignedToMe: TaskStore.isAssignee(task, visibility(viewer)),
      completion:
        task.status === "completed" && task.completedAt !== null && task.outcome !== null
          ? {
              at: task.completedAt,
              by: userRef(task.completedBy),
              outcome: task.outcome,
              data: task.response ?? null,
              comment: task.comment,
            }
          : null,
      source: viewer.canManage ? { kind: task.source.kind, ref: task.source.ref } : { kind: task.source.kind },
      version: task.version,
    };
  }

  return {
    /**
     * Registers the callbacks of a task source. Replaces an earlier handler
     * for the same kind.
     *
     * @param kind - Source kind (e.g. `workflow`)
     * @param handler - The callbacks
     * @returns A function that unregisters the handler
     */
    registerSourceHandler(kind: string, handler: HitlSourceHandler): () => void {
      sourceHandlers.set(kind, handler);
      return () => {
        if (sourceHandlers.get(kind) === handler) sourceHandlers.delete(kind);
      };
    },

    /**
     * Subscribes to task changes.
     *
     * @param listener - Called synchronously after every change
     * @returns A function that unsubscribes
     */
    subscribe(listener: (change: HitlChange) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /**
     * Starts announcing tasks that reach their `remindAt` while open (`due`
     * changes). Tasks that became due while Palim was down are announced now,
     * so call it once the listeners have subscribed.
     */
    startReminders(): void {
      remindersRunning = true;
      armReminders();
    },

    /** Stops announcing due tasks. */
    stopReminders(): void {
      remindersRunning = false;
      armReminders();
    },

    /**
     * Looks up the files a form's layout shows (`files` blocks) and fixes their
     * content: each file gets an id, and its hash is kept with the task. Call
     * it before {@link createTask} and pass the returned form, which is needed
     * for forms with `files` blocks (others are returned as they are).
     *
     * @param form - The form, its templates resolved
     * @returns The form whose `files` blocks list the files by id
     * @throws {HitlError} 400 when a file cannot be shown, or files are not available
     */
    async prepareTaskForm(form: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
      if (!form || !hasFilesBlock(form)) return form;
      const source = deps.files;
      if (!source) throw new HitlError(400, "Invalid form: files blocks are not available here");
      const files: TaskFileRecord[] = [];
      const layout = await mapLayout(form.layout, "layout", async (block, path) => {
        if (block.type !== "files") return block;
        const entries = readFileEntries(block.files);
        if (!entries) throw new HitlError(400, `Invalid form: ${path}.files must name files by path`);
        const shown: TaskFile[] = [];
        for (const entry of entries) {
          const found = await source.find(entry.path);
          if ("problem" in found) {
            throw new HitlError(
              400,
              `Invalid form: ${path}.files: "${entry.path}" ${TASK_FILE_PROBLEMS[found.problem]}`,
            );
          }
          const name = entry.name ?? found.path.slice(found.path.lastIndexOf("/") + 1);
          const record = { ...found, id: nanoid(12), name };
          files.push(record);
          shown.push({ id: record.id, name, mimeType: record.mimeType, size: record.size });
        }
        return { ...block, files: shown };
      });
      const result = { ...form, layout };
      prepared.set(result, { original: form, files });
      return result;
    },

    /**
     * Creates a task. A form with `files` blocks must come from
     * {@link prepareTaskForm}.
     *
     * @param input - Task content, source, and assignees (users by username)
     * @returns The created task
     * @throws {HitlError} 400 for invalid input, unknown assignees, or no assignees
     */
    createTask(input: CreateTaskInput): TaskRecord {
      if (!Value.Check(CreateTaskInputSchema, input)) {
        const first = [...Value.Errors(CreateTaskInputSchema, input)][0];
        throw new HitlError(400, `Invalid task: ${first ? `${first.path} ${first.message}` : "unknown error"}`);
      }
      const outcomes = input.outcomes ?? [...DEFAULT_HUMAN_TASK_OUTCOMES];
      const ids = outcomes.map((o) => o.id);
      if (new Set(ids).size !== ids.length) throw new HitlError(400, "Outcome IDs must be unique");
      const files = input.form ? prepared.get(input.form) : undefined;
      // A plain JSON Schema is accepted as is: what a form cannot show was never an error there.
      const checked = files?.original ?? input.form;
      const problem = isVersionedForm(checked) ? checkForm(checked)[0] : undefined;
      if (problem) throw new HitlError(400, `Invalid form: ${problem.path} ${problem.message}`);
      if (!files && hasFilesBlock(input.form)) {
        throw new HitlError(400, "Invalid form: a form with files blocks must be prepared with prepareTaskForm");
      }
      let form = normalizeForm(input.form);
      if (form?.layout !== undefined) {
        const settled = settleLayout(form.layout);
        if (!settled.ok) {
          const [first] = settled.problems;
          throw new HitlError(400, `Invalid form: ${first!.path} ${first!.message}`);
        }
        form = { ...form, layout: settled.layout as FormSpec["layout"] };
      }

      const task = store.insert(
        {
          source: input.source,
          title: input.title,
          body: input.body ?? "",
          context: input.context ?? null,
          outcomes,
          form,
          requireComment: input.requireComment ?? false,
          notify: input.notify ?? true,
          priority: input.priority ?? "normal",
          dueAt: input.dueAt ?? null,
          remindAt: input.remindAt ?? null,
          createdBy: input.createdBy ?? null,
          assignees: resolveAssignees(input.assignees),
        },
        now(),
        files?.files,
      );
      if (input.form) prepared.delete(input.form);
      notify({ type: "created", task });
      if (input.remindAt != null) armReminders();
      return task;
    },

    /**
     * Returns a task with its history. The first view by an assignee of an
     * open task is recorded in the history. Who was notified is shown to
     * managers only: it lists everyone who holds an assigned role.
     *
     * @param id - Task ID
     * @param viewer - The acting user
     * @returns The task detail
     * @throws {HitlError} 404 if the task does not exist or is not visible
     */
    getTask(id: string, viewer: HitlViewer): HumanTaskDetail {
      const task = loadVisible(id, viewer);
      if (task.status === "open" && canRespond(task, viewer) && !store.hasViewed(id, viewer.userId)) {
        store.appendEvent({ taskId: id, at: now(), actorId: viewer.userId, kind: "viewed", data: null });
      }
      return {
        ...toView(task, viewer),
        history: store
          .listEvents(id)
          .filter((e) => viewer.canManage || !isNotificationEvent(e.kind))
          .map((e) => ({ at: e.at, kind: e.kind, actor: userRef(e.actorId), data: e.data })),
      };
    },

    /**
     * Returns a file a task shows, if it is unchanged since the task was created.
     *
     * @param id - Task ID
     * @param fileId - File ID within the task
     * @param viewer - The acting user
     * @returns The file and its bytes
     * @throws {HitlError} 404 if the task is not visible, shows no such file, or the file is gone; 409 if it changed
     */
    async getTaskFile(
      id: string,
      fileId: string,
      viewer: HitlViewer,
    ): Promise<{ file: TaskFileRecord; bytes: Uint8Array }> {
      loadVisible(id, viewer);
      const file = store.getFile(id, fileId);
      if (!file || !deps.files) throw new HitlError(404, "File not found");
      const read = await deps.files.read(file);
      if (!read.ok) {
        throw read.reason === "changed"
          ? new HitlError(409, "The file has changed since the task was created")
          : new HitlError(404, "The file is no longer available");
      }
      return { file, bytes: read.bytes };
    },

    /**
     * Lists the tasks a viewer may see, newest first.
     *
     * @param viewer - The acting user
     * @param options - Scope, status, paging
     * @returns A page of tasks
     * @throws {HitlError} 403 for `scope: "all"` without manage rights, 400 for a bad cursor
     */
    listTasks(viewer: HitlViewer, options: ListTasksOptions = {}): TaskPage {
      const scope = options.scope ?? "mine";
      if (scope === "all") requireManager(viewer);
      const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
      const records = store.list({
        status: options.status,
        visibleTo: scope === "all" ? undefined : visibility(viewer),
        completedByViewer: scope === "completed",
        limit: limit + 1,
        before: options.cursor ? decodeCursor(options.cursor) : undefined,
      });
      const page = records.slice(0, limit);
      return {
        tasks: page.map((t) => toView(t, viewer)),
        nextCursor: records.length > limit ? encodeCursor(page[page.length - 1]!) : null,
      };
    },

    /**
     * Counts the open tasks assigned to a viewer.
     *
     * @param viewer - The acting user
     * @returns Open and due-soon counts
     */
    countTasks(viewer: HitlViewer): HumanTaskCounts {
      const assignedTo = visibility(viewer);
      return {
        open: store.countOpen({ assignedTo }),
        dueSoon: store.countOpen({ assignedTo, dueBefore: now() + DUE_SOON_MS }),
      };
    },

    /**
     * Answers a task and hands the answer to its source.
     *
     * @param id - Task ID
     * @param viewer - The acting user
     * @param input - Outcome, form data, comment, expected version
     * @returns The completed task
     * @throws {HitlError} 404 not visible, 403 not an assignee, 409 no longer open or changed, 422 invalid answer
     */
    async completeTask(id: string, viewer: HitlViewer, input: CompleteTaskInput): Promise<HumanTask> {
      const task = loadVisible(id, viewer);
      if (task.status !== "open") throw new HitlError(409, `Task is already ${task.status}`);
      if (!canRespond(task, viewer)) throw new HitlError(403, "You are not assigned to this task");

      const outcome = task.outcomes.find((o) => o.id === input.outcome);
      if (!outcome) throw new HitlError(422, `Unknown outcome "${input.outcome}"`);
      const comment = typeof input.comment === "string" && input.comment.trim() !== "" ? input.comment.trim() : null;
      if ((task.requireComment || outcome.requiresComment) && comment === null)
        throw new HitlError(422, "A comment is required");
      if (comment !== null && comment.length > 5000) throw new HitlError(422, "Comment is too long");

      let data: Record<string, unknown> | null = null;
      let files: Extract<Awaited<ReturnType<TaskUploads["resolve"]>>, { ok: true }> | null = null;
      if (task.form) {
        const result = evaluateForm(task.form, input.data ?? {}, {
          complete: outcome.requiresForm !== false,
          outcome: outcome.id,
        });
        if (!result.valid) throw new HitlError(422, "Form data is invalid", result.errors);
        data = result.data;
        if (formFields(task.form).some(isFileField)) {
          if (!deps.uploads) throw new HitlError(409, "This form needs file uploads, which are not available");
          const resolved = await deps.uploads.resolve(viewer.userId, { kind: "task", id }, task.form, data);
          if (!resolved.ok) throw new HitlError(422, "Form data is invalid", resolved.errors);
          files = resolved;
          data = resolved.data;
        }
      }

      const completed = store.complete(id, input.version ?? task.version, {
        by: viewer.userId,
        outcome: input.outcome,
        response: data,
        comment,
        at: now(),
      });
      if (!completed) {
        await files?.rollback();
        const current = store.get(id);
        throw new HitlError(
          409,
          current && current.status !== "open"
            ? `Task is already ${current.status}`
            : "Task has changed since it was loaded; reload and try again",
        );
      }

      await files?.commit();
      const updated = store.get(id)!;
      notify({ type: "updated", task: updated, previous: task });
      await callSource(updated, (h) => h.onCompleted && (() => h.onCompleted!(updated)));
      return toView(updated, viewer);
    },

    /**
     * Cancels an open task (managers) and tells its source.
     *
     * @param id - Task ID
     * @param viewer - The acting user
     * @param reason - Optional reason, recorded in the history
     * @returns The cancelled task
     * @throws {HitlError} 403 without manage rights, 404 not found, 409 not open
     */
    async cancelTask(id: string, viewer: HitlViewer, reason: string | null = null): Promise<HumanTask> {
      requireManager(viewer);
      const task = loadVisible(id, viewer);
      if (!store.finish(id, "cancelled", { actorId: viewer.userId, data: reason ? { reason } : null, at: now() })) {
        throw new HitlError(409, `Task is already ${store.get(id)?.status ?? task.status}`);
      }
      const updated = store.get(id)!;
      notify({ type: "updated", task: updated, previous: task });
      await callSource(updated, (h) => h.onCancelled && (() => h.onCancelled!(updated, reason)));
      return toView(updated, viewer);
    },

    /**
     * Replaces the assignees of an open task (managers).
     *
     * @param id - Task ID
     * @param viewer - The acting user
     * @param assignees - New assignees (users by username)
     * @returns The updated task
     * @throws {HitlError} 403 without manage rights, 404 not found, 400 invalid assignees, 409 not open
     */
    reassignTask(id: string, viewer: HitlViewer, assignees: { users?: string[]; roles?: string[] }): HumanTask {
      requireManager(viewer);
      const previous = loadVisible(id, viewer);
      const resolved = resolveAssignees(assignees);
      if (!store.reassign(id, resolved, viewer.userId, now())) {
        throw new HitlError(409, `Task is already ${store.get(id)?.status ?? "closed"}`);
      }
      const updated = store.get(id)!;
      notify({ type: "updated", task: updated, previous });
      return toView(updated, viewer);
    },

    /**
     * Cancels all open tasks of a source (e.g. when a workflow run ends).
     * The source is not called back, since it initiated the cancellation.
     *
     * @param kind - Source kind
     * @param sourceId - Source grouping ID
     * @param reason - Optional reason, recorded in the history
     * @returns The number of cancelled tasks
     */
    cancelBySource(kind: string, sourceId: string, reason: string | null = null): number {
      let cancelled = 0;
      for (const task of store.listOpenBySource(kind, sourceId)) {
        if (store.finish(task.id, "cancelled", { data: reason ? { reason } : null, at: now() })) {
          cancelled++;
          notify({ type: "updated", task: store.get(task.id)!, previous: task });
        }
      }
      return cancelled;
    },

    /**
     * Lists the open tasks of a source (e.g. to find the task of a waiting
     * workflow step).
     *
     * @param kind - Source kind
     * @param sourceId - Source grouping ID
     * @returns The open task records
     */
    listOpenBySource(kind: string, sourceId: string): TaskRecord[] {
      return store.listOpenBySource(kind, sourceId);
    },

    /**
     * Lists all tasks of a source, in any status.
     *
     * @param kind - Source kind
     * @param sourceId - Source grouping ID
     * @returns The task records, oldest first
     */
    listBySource(kind: string, sourceId: string): TaskRecord[] {
      return store.listBySource(kind, sourceId);
    },

    /**
     * Lists a task's history without visibility checks (for sources).
     *
     * @param taskId - Task ID
     * @returns The history entries, oldest first
     */
    listEvents(taskId: string): TaskEventRecord[] {
      return store.listEvents(taskId);
    },

    /**
     * Marks an open task as expired (called by its source on timeout).
     *
     * @param id - Task ID
     * @returns True if the task was open and is now expired
     */
    expireTask(id: string): boolean {
      const previous = store.get(id);
      if (!previous || !store.finish(id, "expired", { at: now() })) return false;
      notify({ type: "updated", task: store.get(id)!, previous });
      return true;
    },

    /**
     * Describes a user for display.
     *
     * @param id - User ID
     * @returns The user reference, or null if unknown
     */
    describeUser(id: string): HumanTaskUserRef | null {
      return directory.describeUser(id);
    },

    /**
     * Whether any assignee can answer a task right now. Computed from the
     * current accounts, so it follows reassignments, disabled accounts and role
     * changes. When false, only people who manage tasks can still answer it.
     *
     * @param task - The task
     * @returns True if at least one assignee is enabled and may answer tasks
     */
    anyAssigneeCanAnswer(task: TaskRecord): boolean {
      return directory.anyCanAnswer(task.assignees);
    },

    /**
     * Lists the users and roles a task or a portal trigger can name.
     *
     * @returns The users (disabled ones included) and roles
     */
    listPeople(): HitlPeople {
      return directory.listPeople();
    },

    /**
     * Returns a task record without visibility checks (for sources and
     * internal callers).
     *
     * @param id - Task ID
     * @returns The task, or null if not found
     */
    getRecord(id: string): TaskRecord | null {
      return store.get(id);
    },

    /**
     * Converts a task record to the wire shape for a viewer, or null if the
     * viewer may not see it (used to fan out live updates).
     *
     * @param task - The task
     * @param viewer - The viewing user
     * @returns The task view, or null when not visible
     */
    viewFor(task: TaskRecord, viewer: HitlViewer): HumanTask | null {
      return canSee(task, viewer) ? toView(task, viewer) : null;
    },
  };
}

/** The HITL service. */
export type HitlService = ReturnType<typeof createHitlService>;
