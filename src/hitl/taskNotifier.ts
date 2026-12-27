/**
 * Personal notifications about human tasks.
 *
 * Tells everyone a task is assigned to (directly or through a role) that it
 * waits for them: when it is created, when it is reassigned to them, and when
 * it reaches its due time. How a person is reached belongs to their account,
 * not to a workflow: extensions register {@link HitlChannel}s, and each account
 * may choose one or turn notifications off.
 *
 * Pending notifications are kept in `hitl_notifications` until they are sent
 * or given up, so a restart loses none; one that was being sent at that moment
 * may be sent twice. The outcome goes into the task's history. A notification
 * never affects the task or the run that created it.
 *
 * @module
 */

import { NOTIFY_CHANNEL_OFF, type PortalNotificationSettings, portalTaskUrl } from "@shared/portal";
import { asc, eq, lte, min } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import { hitlNotifications } from "./hitlSchema";
import type { HitlService } from "./hitlService";
import type { TaskStore } from "./taskStore";
import type { HitlChange, HitlChannel, HitlNotification, HitlRecipient, TaskAssignees, TaskRecord } from "./types";

const log = createLogger("TaskNotifier");

/** Pauses before each further attempt; after the last one the notification is given up. */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

/** How long a channel may take for one notification. */
const DELIVERY_TIMEOUT_MS = 30_000;

/** How many notifications are sent at the same time. */
const BATCH_SIZE = 5;

/** Longest delay `setTimeout` supports. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Pause after an unexpected error (e.g. a locked database). */
const ERROR_PAUSE_MS = 60_000;

/** Shortest time between two test notifications of one account. */
const TEST_INTERVAL_MS = 30_000;

/** Longest error text kept in a task's history. */
const MAX_ERROR_LENGTH = 300;

/** An account that can be notified, with its choice of channel. */
export interface NotifiableUser extends HitlRecipient {
  /** Chosen channel ID, {@link NOTIFY_CHANNEL_OFF}, or null for any channel that reaches the account. */
  notifyChannel: string | null;
}

/** Account lookups the notifier needs. */
export interface RecipientDirectory {
  /** The enabled accounts that are assigned (directly or by role) and may answer tasks, each once. */
  listRecipients(assignees: TaskAssignees): NotifiableUser[];
  /** One account, whatever its state (null if unknown). */
  getRecipient(userId: string): NotifiableUser | null;
}

/** Dependencies of {@link createTaskNotifier}. */
export interface TaskNotifierDeps {
  db: BunSQLiteDatabase<Record<string, unknown>>;
  store: TaskStore;
  hitl: Pick<HitlService, "subscribe">;
  directory: RecipientDirectory;
  /** The portal's public URL, empty when not set (notifications then carry no link). */
  portalUrl: string;
  /** Time zone notifications show times in (IANA name), empty for the server's. */
  timeZone: string;
  /** Clock (injectable for tests). */
  now?: () => number;
}

/** Result of {@link TaskNotifier.sendTest}. */
export type TestNotificationResult =
  | { ok: true; channel: string }
  | { ok: false; reason: "unreachable" }
  | { ok: false; reason: "tooSoon" }
  | { ok: false; reason: "failed"; error: string };

type PendingRow = typeof hitlNotifications.$inferSelect;

/** What became of one attempt; `retry` and `dropped` leave no trace in the history. */
type AttemptResult =
  | { kind: "sent" | "unreachable"; user: NotifiableUser }
  | { kind: "failed"; user: NotifiableUser; error: string }
  | { kind: "retry" | "dropped" };

/** Whether a delivery error cannot go away by trying again (`permanent: true` on the error). */
function isPermanent(err: unknown): boolean {
  return err instanceof Error && (err as Error & { permanent?: unknown }).permanent === true;
}

/** The message of an error, shortened. */
function errorText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

/**
 * Creates the notifier. It queues notifications right away and sends them once
 * {@link TaskNotifier.start} was called.
 *
 * @param deps - Database, task store, HITL service, account lookups, portal URL, clock
 * @returns The notifier
 */
export function createTaskNotifier(deps: TaskNotifierDeps) {
  const { db, store, directory, portalUrl } = deps;
  const now = deps.now ?? Date.now;
  const timeZone = deps.timeZone || new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const channels = new Map<string, HitlChannel>();
  const lastTests = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let sending: Promise<void> | null = null;
  const abort = new AbortController();

  /** The channels that are set up, by ID. */
  function readyChannels(): [string, HitlChannel][] {
    return [...channels].filter(([, channel]) => channel.isReady());
  }

  /**
   * The channel to reach an account through: the chosen one, or any other that
   * reaches it, so a disabled extension does not silence people.
   */
  function channelFor(user: NotifiableUser): [string, HitlChannel] | null {
    const usable = readyChannels().filter(([, channel]) => channel.canReach(user));
    return usable.find(([id]) => id === user.notifyChannel) ?? usable[0] ?? null;
  }

  /** Sends one notification within the time limit. */
  async function deliver(channel: HitlChannel, user: NotifiableUser, notification: HitlNotification): Promise<void> {
    const limit = AbortSignal.timeout(DELIVERY_TIMEOUT_MS);
    const signal = AbortSignal.any([limit, abort.signal]);
    const { notifyChannel: _choice, ...recipient } = user;
    // The race bounds a channel that ignores the signal.
    await Promise.race([
      channel.deliver(notification, recipient, signal),
      new Promise<never>((_, reject) => {
        const onAbort = () => reject(new Error(limit.aborted ? "No answer in time" : "Stopped"));
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  }

  /** Queues notifications about a task for the accounts, unless no channel is set up at all. */
  function enqueue(task: TaskRecord, users: NotifiableUser[], reason: PendingRow["reason"]): void {
    const wanted = users.filter((user) => user.notifyChannel !== NOTIFY_CHANNEL_OFF);
    if (!task.notify || wanted.length === 0 || readyChannels().length === 0) return;
    db.insert(hitlNotifications)
      .values(wanted.map((user) => ({ taskId: task.id, userId: user.id, reason, nextAttemptAt: now() })))
      .run();
    arm();
  }

  /** Queues what a task change calls for. */
  function onChange({ type, task, previous }: HitlChange): void {
    if (type !== "updated") {
      enqueue(task, directory.listRecipients(task.assignees), type);
      return;
    }
    if (task.status !== "open" || !previous) return;
    const before = new Set(directory.listRecipients(previous.assignees).map((user) => user.id));
    const added = directory.listRecipients(task.assignees).filter((user) => !before.has(user.id));
    enqueue(task, added, "reassigned");
  }

  /** Tries to send one pending notification and updates its row. */
  async function attempt(row: PendingRow): Promise<AttemptResult> {
    const remove = () => db.delete(hitlNotifications).where(eq(hitlNotifications.id, row.id)).run();
    const task = store.get(row.taskId);
    // Answered, reassigned, or the account changed in the meantime: nothing to tell any more.
    const user =
      task?.status === "open"
        ? directory.listRecipients(task.assignees).find((candidate) => candidate.id === row.userId)
        : undefined;
    if (!task || !user || user.notifyChannel === NOTIFY_CHANNEL_OFF) {
      remove();
      return { kind: "dropped" };
    }
    try {
      // No channel at all is a passing state (its extension is being reloaded): try again later.
      if (readyChannels().length === 0) throw new Error("No notification channel is set up");
      const found = channelFor(user);
      if (!found) {
        remove();
        return { kind: "unreachable", user };
      }
      await deliver(found[1], user, {
        reason: row.reason as HitlNotification["reason"],
        title: task.title,
        priority: task.priority,
        dueAt: task.dueAt,
        timeZone,
        url: portalUrl ? portalTaskUrl(portalUrl, task.id) : null,
      });
      remove();
      return { kind: "sent", user };
    } catch (err) {
      // Stopping is no failed attempt; it is sent after the restart.
      if (abort.signal.aborted) return { kind: "retry" };
      const delay = RETRY_DELAYS_MS[row.attempts];
      const error = errorText(err);
      if (delay === undefined || isPermanent(err)) {
        remove();
        log.error(`Notifying ${user.username} about task ${task.id} failed: ${error}`);
        return { kind: "failed", user, error };
      }
      db.update(hitlNotifications)
        .set({ attempts: row.attempts + 1, nextAttemptAt: now() + delay })
        .where(eq(hitlNotifications.id, row.id))
        .run();
      log.warn(`Notifying ${user.username} about task ${task.id} failed, trying again later: ${error}`);
      return { kind: "retry" };
    }
  }

  /** Records the outcome of a batch in the tasks' histories, one entry per task and outcome. */
  function record(rows: PendingRow[], results: AttemptResult[]): void {
    const entries = new Map<string, { taskId: string; kind: HistoryKind; users: string[]; error?: string }>();
    for (const [i, result] of results.entries()) {
      if (!("user" in result)) continue;
      const kind = HISTORY_KINDS[result.kind];
      const error = result.kind === "failed" ? result.error : undefined;
      const { taskId } = rows[i]!;
      const key = JSON.stringify([taskId, kind, error]);
      const entry = entries.get(key) ?? { taskId, kind, users: [], ...(error ? { error } : {}) };
      entry.users.push(result.user.username);
      entries.set(key, entry);
    }
    for (const { taskId, kind, ...data } of entries.values()) {
      store.appendEvent({ taskId, at: now(), actorId: null, kind, data });
    }
  }

  /** Sends everything that is due, in batches. */
  async function sendDue(): Promise<void> {
    while (running) {
      const rows = db
        .select()
        .from(hitlNotifications)
        .where(lte(hitlNotifications.nextAttemptAt, now()))
        .orderBy(asc(hitlNotifications.nextAttemptAt), asc(hitlNotifications.id))
        .limit(BATCH_SIZE)
        .all();
      if (rows.length === 0) return;
      record(rows, await Promise.all(rows.map(attempt)));
    }
  }

  /** Runs one sending pass; only one at a time. */
  function send(): void {
    timer = null;
    sending = sendDue()
      .then(
        () => 0,
        (err) => {
          log.error("Sending task notifications failed:", err);
          return ERROR_PAUSE_MS;
        },
      )
      .then((pause) => {
        sending = null;
        arm(pause);
      });
  }

  /** Arms the timer for the next pending notification, unless one is being sent (that re-arms when done). */
  function arm(pause = 0): void {
    if (timer) clearTimeout(timer);
    timer = null;
    if (!running || sending) return;
    let delay = pause;
    if (pause === 0) {
      const next = db
        .select({ at: min(hitlNotifications.nextAttemptAt) })
        .from(hitlNotifications)
        .get()?.at;
      if (next == null) return;
      delay = Math.max(next - now(), 0);
    }
    timer = setTimeout(send, Math.min(delay, MAX_TIMER_MS));
  }

  const unsubscribe = deps.hitl.subscribe(onChange);

  return {
    /**
     * Registers a channel. Replaces an earlier channel with the same ID.
     *
     * @param id - Channel ID (e.g. `email`), as accounts store their choice
     * @param channel - The channel
     * @returns A function that unregisters it
     * @throws When the ID is reserved
     */
    registerChannel(id: string, channel: HitlChannel): () => void {
      if (id === NOTIFY_CHANNEL_OFF) throw new Error(`"${id}" cannot be the ID of a notification channel`);
      channels.set(id, channel);
      return () => {
        if (channels.get(id) === channel) channels.delete(id);
      };
    },

    /**
     * Lists the channels that are set up.
     *
     * @returns Their labels
     */
    channelLabels(): string[] {
      return readyChannels().map(([, channel]) => channel.label);
    },

    /** Starts sending, including what was still pending at the last stop. Call it once channels are registered. */
    start(): void {
      if (running) return;
      running = true;
      arm();
    },

    /** Stops the notifier for good and ends the attempts in progress; what is pending is sent after a restart. */
    async stop(): Promise<void> {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
      unsubscribe();
      abort.abort();
      await sending;
    },

    /**
     * Describes how an account is notified, for its settings page.
     *
     * @param userId - The account
     * @returns Its choice and the channels that are set up, or null if the account is unknown
     */
    settingsFor(userId: string): PortalNotificationSettings | null {
      const user = directory.getRecipient(userId);
      if (!user) return null;
      return {
        channel: user.notifyChannel,
        email: user.email,
        channels: readyChannels().map(([id, channel]) => ({
          id,
          label: channel.label,
          reachable: channel.canReach(user),
        })),
      };
    },

    /**
     * Whether an account may choose a value.
     *
     * @param choice - Channel ID, `off`, or null for the default
     * @returns True for a registered channel, `off`, and null
     */
    isValidChoice(choice: string | null): boolean {
      return choice === null || choice === NOTIFY_CHANNEL_OFF || channels.has(choice);
    },

    /**
     * Sends an account a test notification through the channel tasks would use.
     *
     * @param userId - The account
     * @returns The channel used, or why nothing was sent
     */
    async sendTest(userId: string): Promise<TestNotificationResult> {
      const user = directory.getRecipient(userId);
      const found = user && user.notifyChannel !== NOTIFY_CHANNEL_OFF ? channelFor(user) : null;
      if (!user || !found) return { ok: false, reason: "unreachable" };
      if (now() - (lastTests.get(userId) ?? Number.NEGATIVE_INFINITY) < TEST_INTERVAL_MS) {
        return { ok: false, reason: "tooSoon" };
      }
      lastTests.set(userId, now());
      const [id, channel] = found;
      try {
        await deliver(channel, user, {
          reason: "test",
          title: null,
          priority: "normal",
          dueAt: null,
          timeZone,
          url: portalUrl || null,
        });
        return { ok: true, channel: id };
      } catch (err) {
        const error = errorText(err);
        log.warn(`Test notification for ${user.username} failed: ${error}`);
        return { ok: false, reason: "failed", error };
      }
    },
  };
}

/** The history kind of each outcome. */
const HISTORY_KINDS = {
  sent: "notified",
  failed: "notify_failed",
  unreachable: "notify_unreachable",
} as const;

type HistoryKind = (typeof HISTORY_KINDS)[keyof typeof HISTORY_KINDS];

/** The task notifier. */
export type TaskNotifier = ReturnType<typeof createTaskNotifier>;
