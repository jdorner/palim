/**
 * What portal users started.
 *
 * Every submission carries a key the client chose. Sending the same key again
 * (a double tap, or a retry after a lost response) returns the run that was
 * already started instead of starting another one.
 *
 * @module
 */

import { and, eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { nanoid } from "nanoid";
import { portalSubmissions } from "./portalSchema";

/** Identifies a submission. */
export interface SubmissionKey {
  /** ID of the submitting user. */
  userId: string;
  /** Name of the workflow to start. */
  workflow: string;
  /** The client's key. */
  clientKey: string;
}

/** Records submissions and starts each one only once. */
export class PortalSubmissions {
  readonly #db: BunSQLiteDatabase<Record<string, unknown>>;
  /** Submissions being started, by key. */
  readonly #starting = new Map<string, Promise<{ runId: string }>>();

  /** @param db - The database */
  constructor(db: BunSQLiteDatabase<Record<string, unknown>>) {
    this.#db = db;
  }

  /**
   * Starts a submission, or returns the run an earlier call with the same key started.
   *
   * @param key - The submission
   * @param start - Starts the run. When it throws, nothing is recorded and the key can be used again
   * @returns The run
   */
  async once(key: SubmissionKey, start: () => Promise<{ runId: string }>): Promise<{ runId: string }> {
    const id = JSON.stringify([key.userId, key.workflow, key.clientKey]);
    const running = this.#starting.get(id);
    if (running) return running;
    const earlier = this.#db
      .select({ runId: portalSubmissions.runId })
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

    const promise = start().then(({ runId }) => {
      this.#db
        .insert(portalSubmissions)
        .values({ id: nanoid(), ...key, runId, submittedAt: Date.now() })
        .run();
      return { runId };
    });
    this.#starting.set(id, promise);
    try {
      return await promise;
    } finally {
      this.#starting.delete(id);
    }
  }
}
