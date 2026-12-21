/**
 * Files picked in a form: each is uploaded on its own right after picking, and
 * the answer later refers to it by its upload ID.
 *
 * @module
 */

import type { PortalUpload } from "$shared/portal";
import { ApiError, request, upload } from "../api";
import { randomId } from "../randomId";

/** Uploads running at the same time. */
const MAX_PARALLEL = 3;

/** Where a picked file stands. */
export type FileStatus = "waiting" | "uploading" | "done" | "failed";

/** A file picked for a form field. */
export class FileItem {
  /** Key for lists. */
  readonly key = randomId();
  /** Where the file stands. */
  status = $state<FileStatus>("waiting");
  /** Sent share, 0 to 1. */
  progress = $state(0);
  /** Why the upload failed. */
  error = $state<ApiError | null>(null);
  /** Object URL of the picture, or null when the file cannot be shown. */
  preview = $state<string | null>(null);
  /** Upload ID once uploaded. */
  id: string | null = null;
  /** Aborts the running upload. */
  abort: AbortController | null = null;

  /**
   * @param field - Key of the file field
   * @param file - The picked file
   */
  constructor(
    readonly field: string,
    readonly file: File,
  ) {
    if (file.type.startsWith("image/")) this.preview = URL.createObjectURL(file);
  }

  /** Whether trying again can help (not for a refused size or type). */
  get retryable(): boolean {
    return this.status === "failed" && this.error?.status !== 413 && this.error?.status !== 415;
  }

  /** Stops the upload and frees the preview. */
  release(): void {
    this.abort?.abort();
    if (this.preview) URL.revokeObjectURL(this.preview);
    this.preview = null;
  }
}

/** Uploads the files of one form. */
export class FormUploads {
  readonly #path: string;
  readonly #items = new Set<FileItem>();
  #running = 0;

  /** @param target - API path of what is being answered, e.g. `/api/portal/tasks/<id>` */
  constructor(target: string) {
    this.#path = `${target}/uploads`;
  }

  /**
   * Starts uploading a file.
   *
   * @param field - Key of the file field
   * @param file - The picked file
   * @returns The file's state
   */
  add(field: string, file: File): FileItem {
    const item = new FileItem(field, file);
    this.#items.add(item);
    this.#pump();
    return item;
  }

  /**
   * Uploads a file again after a failure.
   *
   * @param item - The failed file
   */
  retry(item: FileItem): void {
    if (item.status !== "failed") return;
    item.status = "waiting";
    item.error = null;
    this.#pump();
  }

  /**
   * Removes a file, also from the server.
   *
   * @param item - The file
   */
  remove(item: FileItem): void {
    this.#items.delete(item);
    item.release();
    if (item.id) this.#discard(item.id);
  }

  /** Removes all files, e.g. when the page closes without sending. */
  clear(): void {
    for (const item of this.#items) this.remove(item);
  }

  /**
   * Removes the files that are no longer a value of the form.
   *
   * @param values - The input values by field key
   */
  keepOnly(values: Record<string, unknown>): void {
    for (const item of this.#items) {
      const kept = values[item.field];
      if (!Array.isArray(kept) || !kept.includes(item)) this.remove(item);
    }
  }

  /** Forgets all files after the answer was accepted; the server has moved them. */
  sent(): void {
    for (const item of this.#items) item.release();
    this.#items.clear();
  }

  /** Deletes an upload. A failure does not matter: the server deletes unsent files after a day. */
  #discard(id: string): void {
    request(`${this.#path}/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  }

  /** Starts waiting uploads while there is room. */
  #pump(): void {
    for (const item of this.#items) {
      if (this.#running >= MAX_PARALLEL) return;
      if (item.status === "waiting") void this.#send(item);
    }
  }

  async #send(item: FileItem): Promise<void> {
    this.#running++;
    item.status = "uploading";
    item.progress = 0;
    item.abort = new AbortController();
    const form = new FormData();
    form.append("field", item.field);
    form.append("file", item.file, item.file.name);
    try {
      const { id } = await upload<PortalUpload>(this.#path, form, {
        onProgress: (share) => {
          item.progress = share;
        },
        signal: item.abort.signal,
      });
      // Removed while the server was answering.
      if (!this.#items.has(item)) this.#discard(id);
      item.id = id;
      item.status = "done";
    } catch (err) {
      item.error = err instanceof ApiError ? err : new ApiError(0, String(err));
      item.status = "failed";
    } finally {
      item.abort = null;
      this.#running--;
      this.#pump();
    }
  }
}
