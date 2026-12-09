/**
 * Finds files of the agent's work directory on the host, for the `file` chat
 * card and `GET /api/files`. The sandbox can create symlinks, so a path is
 * accepted only when its real path (all links resolved) stays inside the real
 * work directory.
 *
 * @module
 */

import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { normalizeWorkPath } from "../../shared/workFiles";

/** A regular file inside the work directory. */
export interface WorkFile {
  /** The path relative to the work directory, normalized. */
  relPath: string;
  /** The file's real path on the host. */
  realPath: string;
  /** Size in bytes. */
  size: number;
  /** Last modification. */
  modified: Date;
}

/** Why a work-dir path could not be used. */
export type WorkFileProblem = "invalid" | "not_found" | "not_a_file";

/**
 * Looks up a file of the work directory.
 *
 * @param root - The work directory on the host
 * @param relPath - A path relative to it
 * @returns The file, or why it cannot be used: `invalid` (empty, absolute
 *   on Windows, or climbing out with `..`), `not_found` (missing, or resolving
 *   outside the work directory), `not_a_file` (a directory or device)
 */
export async function findWorkFile(root: string, relPath: string): Promise<WorkFile | { problem: WorkFileProblem }> {
  const normalized = normalizeWorkPath(relPath);
  if (!normalized) return { problem: "invalid" };
  let realRoot: string;
  let realPath: string;
  try {
    realRoot = await realpath(root);
    realPath = await realpath(path.join(realRoot, normalized));
  } catch {
    return { problem: "not_found" };
  }
  if (!realPath.startsWith(realRoot + path.sep)) return { problem: "not_found" };
  try {
    const info = await stat(realPath);
    if (!info.isFile()) return { problem: "not_a_file" };
    return { relPath: normalized, realPath, size: info.size, modified: info.mtime };
  } catch {
    return { problem: "not_found" };
  }
}

/**
 * Turns a path as the agent sees it into one relative to the work directory.
 *
 * @param sandboxWorkDir - Where the work directory is mounted in the sandbox
 * @param cwd - The shell's working directory
 * @param ref - The path the agent gave, absolute or relative to `cwd`
 * @returns The path relative to the work directory, or `null` when it lies outside it
 */
export function sandboxPathToWorkPath(sandboxWorkDir: string, cwd: string, ref: string): string | null {
  const absolute = path.posix.resolve(cwd, ref);
  if (!absolute.startsWith(`${sandboxWorkDir}/`)) return null;
  return normalizeWorkPath(absolute.slice(sandboxWorkDir.length + 1));
}
