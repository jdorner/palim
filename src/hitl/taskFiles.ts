/**
 * Files of the work directory that a task shows (layout `files` blocks).
 *
 * When a task is created, each file is looked up (its real path must stay in
 * the work directory, links included) and hashed. The portal then fetches it
 * by its id; it gets the file only while the content still has that hash, so
 * the file a person approves is the one they were shown.
 *
 * @module
 */

import { WORK_FILE_DOWNLOAD_MAX_BYTES, workFileMimeType } from "@shared/workFiles";
import { SANDBOX_WORK_DIR } from "@src/tools/sandboxPaths";
import { findWorkFile, sandboxPathToWorkPath } from "@src/tools/workFiles";

/** A file of a task, as stored. */
export interface TaskFileRecord {
  /** File ID within the task. */
  id: string;
  /** Path relative to the work directory. */
  path: string;
  /** Display name. */
  name: string;
  /** MIME type the file is served with. */
  mimeType: string;
  /** Size in bytes when the task was created. */
  size: number;
  /** SHA-256 (hex) when the task was created. */
  sha256: string;
}

/** A looked-up file, ready to be stored. */
export type FoundTaskFile = Omit<TaskFileRecord, "id" | "name">;

/** Why a file cannot be shown. */
export type TaskFileProblem = "invalid" | "not_found" | "not_a_file" | "too_large";

/** Why a file cannot be shown, for the author of the task or message (after the file's path). */
export const TASK_FILE_PROBLEMS: Record<TaskFileProblem, string> = {
  invalid: "is not a path inside the work directory",
  not_found: "was not found in the work directory",
  not_a_file: "is a directory, not a file",
  too_large: "is too large to show",
};

/** Access to the files tasks show. */
export interface TaskFileSource {
  /**
   * Looks up and hashes a file.
   *
   * @param path - Relative to the work directory, or absolute as the agent sees it (`/home/user/work/...`)
   * @returns The file, or why it cannot be shown
   */
  find(path: string): Promise<FoundTaskFile | { problem: TaskFileProblem }>;
  /**
   * Reads a stored file if it is unchanged.
   *
   * @param record - The stored file
   * @returns Its bytes, or `gone` (missing or outside the work directory) / `changed` (other content)
   */
  read(record: TaskFileRecord): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; reason: "gone" | "changed" }>;
}

/** Hashes bytes with SHA-256. */
function sha256(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/**
 * Creates the file source for a work directory.
 *
 * @param workDir - The work directory on the host
 * @returns The file source
 */
export function workDirTaskFiles(workDir: string): TaskFileSource {
  return {
    async find(path) {
      const relPath = path.startsWith("/") ? sandboxPathToWorkPath(SANDBOX_WORK_DIR, SANDBOX_WORK_DIR, path) : path;
      if (!relPath) return { problem: "invalid" };
      const found = await findWorkFile(workDir, relPath);
      if ("problem" in found) return found;
      if (found.size > WORK_FILE_DOWNLOAD_MAX_BYTES) return { problem: "too_large" };
      const bytes = await Bun.file(found.realPath).bytes();
      return {
        path: found.relPath,
        mimeType: workFileMimeType(found.relPath),
        size: bytes.byteLength,
        sha256: sha256(bytes),
      };
    },

    async read(record) {
      const found = await findWorkFile(workDir, record.path);
      if ("problem" in found) return { ok: false, reason: "gone" };
      if (found.size !== record.size) return { ok: false, reason: "changed" };
      // The bytes that are served are the bytes that were hashed.
      const bytes = await Bun.file(found.realPath).bytes();
      return sha256(bytes) === record.sha256 ? { ok: true, bytes } : { ok: false, reason: "changed" };
    },
  };
}
