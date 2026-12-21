/**
 * Files uploaded in the portal.
 *
 * Each file is uploaded on its own before the answer is sent, and waits in
 * `DATA_DIR`, out of the agent's reach. Sending the answer copies its files
 * into the work directory (`uploads/portal/<uuid>/`) and replaces the
 * references in the form data. Files nobody sends are deleted after a day.
 *
 * An upload belongs to one user, one target (workflow or task) and one field:
 * a reference to anything else is refused like one that does not exist.
 *
 * @module
 */

import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  type FileRef,
  type FormError,
  type FormField,
  type FormFile,
  type FormSpec,
  fileRules,
  formFields,
  isFileField,
  matchesAccept,
} from "@shared/forms";
import type { PortalUpload } from "@shared/portal";
import { mainLogger as log } from "@src/utils/logger";
import { and, eq, lt, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { fileTypeFromBuffer } from "file-type";
import { nanoid } from "nanoid";
import { portalUploads } from "./portalSchema";

/** Work-dir-relative directory that submitted files are saved under. */
const SUBMITTED_DIR = "uploads/portal";

/** Longest file name kept. */
const MAX_FILENAME_LENGTH = 120;

/** How long an upload waits to be submitted. */
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;

/** How often expired uploads are deleted. */
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Most waiting files per user. */
export const MAX_PENDING_FILES = 50;

/** Most waiting data per user, in MB. */
export const MAX_PENDING_MB = 300;

const MB = 1024 * 1024;

/** What a file is uploaded for. */
export interface UploadTarget {
  /** A workflow to start, or a task to answer. */
  kind: "workflow" | "task";
  /** Workflow name or task ID. */
  id: string;
}

/** Error with an HTTP status, thrown when a file is refused. */
export class UploadError extends Error {
  /**
   * @param status - 413 too large, 415 type not accepted, 429 too many waiting files
   * @param message - Human-readable reason
   */
  constructor(
    readonly status: 413 | 415 | 429,
    message: string,
  ) {
    super(message);
    this.name = "UploadError";
  }
}

/** Form data whose file references were replaced, or the references that could not be. */
export type ResolvedUploads =
  | { ok: false; errors: FormError[] }
  | {
      ok: true;
      /** The data with file objects. */
      data: Record<string, unknown>;
      /** Deletes the waiting uploads. Call it once the data is accepted. */
      commit(): Promise<void>;
      /** Deletes the copies and keeps the uploads, so the answer can be sent again. */
      rollback(): Promise<void>;
    };

/** Dependencies of {@link PortalUploads}. */
export interface PortalUploadsDeps {
  /** The database. */
  db: BunSQLiteDatabase<Record<string, unknown>>;
  /** Directory for waiting files (outside the agent's work directory). */
  dir: string;
  /** Root that submitted files are copied under (the agent's work directory). */
  workDir: string;
  /** Clock (injectable for tests). */
  now?: () => number;
}

/**
 * Turns a client-supplied file name into a safe single path segment.
 *
 * @param name - The original file name
 * @returns A name without directories or unusual characters ("upload" when nothing is left)
 */
export function sanitizeUploadName(name: string): string {
  const base = path.basename(name.replaceAll("\\", "/"));
  const cleaned = base
    .replace(/[^\p{L}\p{N}._ -]/gu, "_")
    .replace(/^[.\s]+/, "")
    .trim()
    .slice(-MAX_FILENAME_LENGTH)
    // Cutting the front may leave a dot or space there again.
    .replace(/^[.\s]+/, "");
  return cleaned || "upload";
}

/** Adds `-2`, `-3`, ... before the extension until a name is unused (ignoring case). */
function uniqueName(name: string, used: Set<string>): string {
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${stem}-${n}${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

/** Stores uploads until their answer is sent. */
export class PortalUploads {
  readonly #db: PortalUploadsDeps["db"];
  readonly #dir: string;
  readonly #workDir: string;
  readonly #now: () => number;
  #timer: ReturnType<typeof setInterval> | null = null;

  /** @param deps - Database, directories, and clock */
  constructor(deps: PortalUploadsDeps) {
    this.#db = deps.db;
    this.#dir = deps.dir;
    this.#workDir = deps.workDir;
    this.#now = deps.now ?? Date.now;
  }

  /** The stored file of an upload. */
  #file(id: string): string {
    return path.join(this.#dir, id);
  }

  /** The target as stored. */
  #targetKey(target: UploadTarget): string {
    return `${target.kind}:${target.id}`;
  }

  /** Throws when a user has no room for another file. */
  #checkQuota(userId: string, size: number): void {
    const used = this.#db
      .select({ files: sql<number>`count(*)`, bytes: sql<number>`coalesce(sum(${portalUploads.size}), 0)` })
      .from(portalUploads)
      .where(eq(portalUploads.userId, userId))
      .get();
    if ((used?.files ?? 0) >= MAX_PENDING_FILES || (used?.bytes ?? 0) + size > MAX_PENDING_MB * MB) {
      throw new UploadError(429, "Too many files are waiting to be sent; send or remove some first");
    }
  }

  /**
   * Stores an uploaded file.
   *
   * @param userId - ID of the uploading user
   * @param target - What the file is for; the caller has checked that the user may use it
   * @param field - The file field it is for
   * @param file - The file
   * @returns The stored upload
   * @throws {UploadError} When the file is too large, of the wrong type, or the user has too many waiting files
   */
  async add(userId: string, target: UploadTarget, field: FormField, file: Blob): Promise<PortalUpload> {
    const { accept, maxSizeMb } = fileRules(field);
    if (file.size > maxSizeMb * MB) throw new UploadError(413, `The file is larger than ${maxSizeMb} MB`);
    // Before reading the file, and again below, where nothing can come in between.
    this.#checkQuota(userId, file.size);

    const name = sanitizeUploadName(file instanceof File ? file.name : "upload");
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Prefer the type found in the content over the client's claim; text formats fall back to it.
    const claimed = file.type.split(";")[0]!.trim();
    const mimeType = (await fileTypeFromBuffer(bytes))?.mime ?? (claimed || "application/octet-stream");
    if (!matchesAccept(accept, mimeType, name)) {
      throw new UploadError(415, `File type ${mimeType} is not accepted`);
    }

    this.#checkQuota(userId, file.size);
    const id = nanoid();
    this.#db
      .insert(portalUploads)
      .values({
        id,
        userId,
        target: this.#targetKey(target),
        field: field.key,
        name,
        mimeType,
        size: file.size,
        createdAt: this.#now(),
      })
      .run();
    try {
      await Bun.write(this.#file(id), bytes);
    } catch (err) {
      await this.#remove([id]);
      throw err;
    }
    return { id, name, mimeType, size: file.size };
  }

  /**
   * Deletes a waiting file of a user.
   *
   * @param userId - ID of the user
   * @param target - What the file was uploaded for
   * @param id - Upload ID
   * @returns False when the user has no such upload for the target
   */
  async discard(userId: string, target: UploadTarget, id: string): Promise<boolean> {
    if (!this.#find(userId, target, id)) return false;
    await this.#remove([id]);
    return true;
  }

  /** Finds a waiting upload of a user for a target. */
  #find(userId: string, target: UploadTarget, id: string) {
    return this.#db
      .select()
      .from(portalUploads)
      .where(
        and(
          eq(portalUploads.id, id),
          eq(portalUploads.userId, userId),
          eq(portalUploads.target, this.#targetKey(target)),
        ),
      )
      .get();
  }

  /** Deletes uploads with their files. */
  async #remove(ids: string[]): Promise<void> {
    for (const id of ids) {
      this.#db.delete(portalUploads).where(eq(portalUploads.id, id)).run();
      await rm(this.#file(id), { force: true });
    }
  }

  /**
   * Copies the files of an answer into the work directory and replaces their
   * references. Follow up with `commit` or `rollback`.
   *
   * @param userId - ID of the answering user
   * @param target - What is being answered
   * @param form - The form
   * @param data - Data cleaned by `evaluateForm`
   * @returns The resolved data, or the references to missing or foreign files
   */
  async resolve(
    userId: string,
    target: UploadTarget,
    form: FormSpec,
    data: Record<string, unknown>,
  ): Promise<ResolvedUploads> {
    const errors: FormError[] = [];
    const copies: { id: string; file: FormFile }[] = [];
    const usedNames = new Set<string>();
    const relDir = `${SUBMITTED_DIR}/${crypto.randomUUID()}`;
    const resolved = { ...data };

    for (const field of formFields(form).filter(isFileField)) {
      const value = data[field.key] as FileRef | FileRef[] | null;
      const refs = Array.isArray(value) ? value : value ? [value] : [];
      const files: FormFile[] = [];
      for (const { id } of refs) {
        const upload = this.#find(userId, target, id);
        if (!upload || upload.field !== field.key || !(await Bun.file(this.#file(id)).exists())) {
          errors.push({ path: `/${field.key.replaceAll("~", "~0").replaceAll("/", "~1")}`, code: "file" });
          break;
        }
        const name = uniqueName(upload.name, usedNames);
        const file = { path: `${relDir}/${name}`, name, mimeType: upload.mimeType, size: upload.size };
        files.push(file);
        copies.push({ id, file });
      }
      resolved[field.key] = field.kind === "files" ? files : (files[0] ?? null);
    }
    if (errors.length > 0) return { ok: false, errors };

    const rollback = () => rm(path.join(this.#workDir, relDir), { recursive: true, force: true });
    try {
      for (const { id, file } of copies) {
        await Bun.write(path.join(this.#workDir, file.path), Bun.file(this.#file(id)));
      }
    } catch (err) {
      await rollback();
      throw err;
    }
    return {
      ok: true,
      data: resolved,
      rollback,
      commit: () =>
        // The answer is already accepted; whatever stays behind expires.
        this.#remove(copies.map((c) => c.id)).catch((err) => log.warn("Could not delete sent uploads:", err)),
    };
  }

  /**
   * Deletes uploads that were never sent, and files without an upload (left by a crash).
   *
   * @returns The number of expired uploads
   */
  async cleanup(): Promise<number> {
    const expired = this.#db
      .select({ id: portalUploads.id })
      .from(portalUploads)
      .where(lt(portalUploads.createdAt, this.#now() - UPLOAD_TTL_MS))
      .all();
    await this.#remove(expired.map((row) => row.id));

    await mkdir(this.#dir, { recursive: true });
    for (const id of await readdir(this.#dir)) {
      const known = this.#db.select({ id: portalUploads.id }).from(portalUploads).where(eq(portalUploads.id, id)).get();
      if (!known) await rm(this.#file(id), { recursive: true, force: true });
    }
    return expired.length;
  }

  /** Cleans up now and then every hour, until {@link stopCleanup}. */
  startCleanup(): void {
    const run = () =>
      void this.cleanup().then(
        (count) => count > 0 && log.info(`Deleted ${count} portal upload(s) that were never sent`),
        (err) => log.warn("Portal upload cleanup failed:", err),
      );
    run();
    this.#timer = setInterval(run, CLEANUP_INTERVAL_MS);
    this.#timer.unref();
  }

  /** Stops the periodic cleanup. */
  stopCleanup(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }
}
