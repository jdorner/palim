/**
 * What portal users started, and what the started runs told them.
 *
 * Every submission carries a key the client chose. Sending the same key again
 * (a double tap, or a retry after a lost response) returns the submission that
 * was already made instead of starting another run.
 *
 * A submission is recorded before its run starts, so the run's first step can
 * already send it a message. It lives as long as the run: deleting the run
 * deletes it ({@link PortalSubmissions.forgetRuns}).
 *
 * @module
 */

import type { TaskFileRecord } from "@src/hitl";
import { and, asc, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import { nanoid } from "nanoid";
import { portalMessages, portalSubmissions } from "./portalSchema";

const log = createLogger("PortalSubmissions");

/** Identifies a submission. */
export interface SubmissionKey {
  /** ID of the submitting user. */
  userId: string;
  /** Name of the workflow to start. */
  workflow: string;
  /** The client's key. */
  clientKey: string;
}

/** A recorded submission. */
export type SubmissionRecord = typeof portalSubmissions.$inferSelect;

/** A message of a run to the person who submitted it. */
export interface SubmissionMessage {
  /** Message ID. */
  id: string;
  /** Timestamp (epoch ms). */
  createdAt: number;
  /** Markdown text. */
  body: string;
  /** The files, as they were when the message was sent. */
  files: TaskFileRecord[];
}

/** A changed submission, for live updates. */
export interface SubmissionChange {
  /** Submission ID. */
  id: string;
  /** ID of the user who submitted it. */
  userId: string;
}

/** Records submissions, starts each one only once, and keeps their messages. */
export class PortalSubmissions {
  readonly #db: BunSQLiteDatabase<Record<string, unknown>>;
  /** Submissions being started, by key. */
  readonly #starting = new Map<string, Promise<{ id: string; runId: string }>>();
  readonly #listeners = new Set<(change: SubmissionChange) => void>();

  /** @param db - The database */
  constructor(db: BunSQLiteDatabase<Record<string, unknown>>) {
    this.#db = db;
  }

  /**
   * Makes a submission, or returns the one an earlier call with the same key made.
   *
   * @param key - The submission
   * @param title - Title of the workflow in the portal
   * @param start - Starts the run. It calls `open` right before, which records the
   *   submission and returns the ID the run must use. When it throws, nothing stays
   *   recorded and the key can be used again
   * @returns The submission and its run
   */
  async once(
    key: SubmissionKey,
    title: string,
    start: (open: () => string) => Promise<void>,
  ): Promise<{ id: string; runId: string }> {
    const mapKey = JSON.stringify([key.userId, key.workflow, key.clientKey]);
    const running = this.#starting.get(mapKey);
    if (running) return running;
    const earlier = this.#db
      .select({ id: portalSubmissions.id, runId: portalSubmissions.runId })
      .from(portalSubmissions)
      .where(
        and(
          eq(portalSubmissions.userId, key.userId),
          eq(portalSubmissions.workflow, key.workflow),
          eq(portalSubmissions.clientKey, key.clientKey),
        ),
      )
      .get();
    if (earlier) return earlier;

    const promise = this.#start(key, title, start);
    this.#starting.set(mapKey, promise);
    try {
      return await promise;
    } finally {
      this.#starting.delete(mapKey);
    }
  }

  async #start(
    key: SubmissionKey,
    title: string,
    start: (open: () => string) => Promise<void>,
  ): Promise<{ id: string; runId: string }> {
    const made = { id: nanoid(), runId: crypto.randomUUID() as string };
    let opened = false;
    try {
      await start(() => {
        this.#db
          .insert(portalSubmissions)
          .values({ ...made, ...key, title, submittedAt: Date.now() })
          .run();
        opened = true;
        return made.runId;
      });
      if (!opened) throw new Error("The submission was not opened");
    } catch (err) {
      if (opened) this.forgetRuns([made.runId]);
      throw err;
    }
    this.#notify({ id: made.id, userId: key.userId });
    return made;
  }

  /**
   * Lists a user's submissions, newest first.
   *
   * @param userId - The user
   * @param limit - Most submissions to return
   * @param before - Only submissions listed after this one
   * @returns The submissions
   */
  list(userId: string, limit: number, before?: { submittedAt: number; id: string }): SubmissionRecord[] {
    return this.#db
      .select()
      .from(portalSubmissions)
      .where(
        and(
          eq(portalSubmissions.userId, userId),
          before &&
            or(
              lt(portalSubmissions.submittedAt, before.submittedAt),
              and(eq(portalSubmissions.submittedAt, before.submittedAt), lt(portalSubmissions.id, before.id)),
            ),
        ),
      )
      .orderBy(desc(portalSubmissions.submittedAt), desc(portalSubmissions.id))
      .limit(limit)
      .all();
  }

  /**
   * Returns a submission of a user.
   *
   * @param id - Submission ID
   * @param userId - The user
   * @returns The submission, or null when it does not exist or is someone else's
   */
  get(id: string, userId: string): SubmissionRecord | null {
    return (
      this.#db
        .select()
        .from(portalSubmissions)
        .where(and(eq(portalSubmissions.id, id), eq(portalSubmissions.userId, userId)))
        .get() ?? null
    );
  }

  /**
   * Whether a run was started from the portal.
   *
   * @param runId - The run
   * @returns True when it belongs to a submission
   */
  hasRun(runId: string): boolean {
    return this.#byRun(runId) !== null;
  }

  /**
   * Adds a message to the submission of a run.
   *
   * @param runId - The run
   * @param message - Text and files
   * @returns False when the run belongs to no submission (nothing is stored)
   */
  addMessage(runId: string, message: { body: string; files: TaskFileRecord[] }): boolean {
    const submission = this.#byRun(runId);
    if (!submission) return false;
    this.#db
      .insert(portalMessages)
      .values({
        id: nanoid(),
        submissionId: submission.id,
        body: message.body,
        files: JSON.stringify(message.files),
        createdAt: Date.now(),
      })
      .run();
    this.#notify(submission);
    return true;
  }

  /**
   * Returns the messages of a submission.
   *
   * @param submissionId - The submission
   * @returns The messages, oldest first
   */
  messages(submissionId: string): SubmissionMessage[] {
    return this.#db
      .select()
      .from(portalMessages)
      .where(eq(portalMessages.submissionId, submissionId))
      .orderBy(asc(portalMessages.createdAt), asc(sql`rowid`))
      .all()
      .map(({ id, createdAt, body, files }) => ({ id, createdAt, body, files: JSON.parse(files) as TaskFileRecord[] }));
  }

  /**
   * Announces that the state of a run changed, when it belongs to a submission.
   *
   * @param runId - The run
   */
  runChanged(runId: string): void {
    const submission = this.#byRun(runId);
    if (submission) this.#notify(submission);
  }

  /**
   * Deletes the submissions of runs with their messages.
   *
   * @param runIds - The runs
   */
  forgetRuns(runIds: readonly string[]): void {
    if (runIds.length === 0) return;
    const gone = this.#db
      .select()
      .from(portalSubmissions)
      .where(inArray(portalSubmissions.runId, [...runIds]))
      .all();
    if (gone.length === 0) return;
    const ids = gone.map((s) => s.id);
    this.#db.transaction((tx) => {
      tx.delete(portalMessages).where(inArray(portalMessages.submissionId, ids)).run();
      tx.delete(portalSubmissions).where(inArray(portalSubmissions.id, ids)).run();
    });
    for (const submission of gone) this.#notify(submission);
  }

  /**
   * Subscribes to changes of submissions (new, state of the run, message, deleted).
   *
   * @param listener - Called synchronously after every change
   * @returns A function that unsubscribes
   */
  subscribe(listener: (change: SubmissionChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #byRun(runId: string): SubmissionRecord | null {
    return this.#db.select().from(portalSubmissions).where(eq(portalSubmissions.runId, runId)).get() ?? null;
  }

  #notify({ id, userId }: SubmissionChange): void {
    for (const listener of this.#listeners) {
      try {
        listener({ id, userId });
      } catch (err) {
        log.error("Submission listener failed:", err);
      }
    }
  }
}
