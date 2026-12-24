/**
 * Submission state: the list of what the user started, and live updates from
 * the portal event stream.
 *
 * @module
 */

import { request } from "$app/api";
import type { PortalEvent, PortalSubmission, PortalSubmissionDetail, PortalSubmissionPage } from "$shared/portal";

/** Submissions per page. */
const PAGE_SIZE = 30;

/** Most submissions the server returns at once. */
const MAX_PAGE_SIZE = 100;

/** Reactive submission store. */
class SubmissionStore {
  /** The loaded submissions, newest first. */
  items = $state<PortalSubmission[]>([]);
  /** Cursor of the next page (null: all loaded). */
  nextCursor = $state<string | null>(null);
  /** Whether the list has been loaded once. */
  loaded = $state(false);
  /** Whether a load is in flight. */
  loading = $state(false);
  /** Load error message. */
  error = $state<string | null>(null);
  /** Bumped when a submission changed (`id` null: any may have), so an open page can reload. */
  changed = $state<{ id: string | null; at: number } | null>(null);
  /** A change arrived during a load: load again after it. */
  #stale = false;
  /** Bumped on sign-out, so a late response of the previous account is dropped. */
  #epoch = 0;

  /**
   * Loads the list, or its next page.
   *
   * @param more - Append the next page instead of reloading what is shown
   */
  async load(more = false): Promise<void> {
    if (this.loading) {
      if (!more) this.#stale = true;
      return;
    }
    if (more && !this.nextCursor) return;
    const epoch = this.#epoch;
    this.loading = true;
    this.error = null;
    try {
      const limit = more ? PAGE_SIZE : Math.min(Math.max(this.items.length, PAGE_SIZE), MAX_PAGE_SIZE);
      const cursor = more && this.nextCursor ? `&cursor=${encodeURIComponent(this.nextCursor)}` : "";
      const page = await request<PortalSubmissionPage>(`/api/portal/submissions?limit=${limit}${cursor}`);
      if (epoch !== this.#epoch) return;
      this.items = more ? [...this.items, ...page.submissions] : page.submissions;
      this.nextCursor = page.nextCursor;
      this.loaded = true;
    } catch (err) {
      if (epoch === this.#epoch) this.error = err instanceof Error ? err.message : String(err);
    } finally {
      if (epoch === this.#epoch) {
        this.loading = false;
        if (this.#stale) {
          this.#stale = false;
          void this.load();
        }
      }
    }
  }

  /**
   * Loads one submission.
   *
   * @param id - Submission ID
   * @returns The submission with its messages and tasks
   * @throws {ApiError} 404 when it does not exist
   */
  fetch(id: string): Promise<PortalSubmissionDetail> {
    return request<{ submission: PortalSubmissionDetail }>(`/api/portal/submissions/${encodeURIComponent(id)}`).then(
      (r) => r.submission,
    );
  }

  /**
   * Applies a live event.
   *
   * @param event - The portal event
   */
  handleEvent(event: PortalEvent): void {
    // `ready`: (re)connected, changes may have been missed.
    if (event.type !== "ready" && event.type !== "submission_changed") return;
    this.changed = { id: event.type === "ready" ? null : event.submissionId, at: Date.now() };
    if (this.loaded) void this.load();
  }

  /** Clears everything (sign-out). */
  reset(): void {
    this.#epoch++;
    this.#stale = false;
    this.items = [];
    this.nextCursor = null;
    this.loaded = false;
    this.loading = false;
    this.error = null;
    this.changed = null;
  }
}

/** The submission store. */
export const submissions = new SubmissionStore();
