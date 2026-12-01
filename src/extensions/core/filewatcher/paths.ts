/**
 * Path scoping for file watchers: every watched directory and every reported
 * file must lie inside the work directory, after `..` segments and symlinks
 * are resolved.
 */

import path from "node:path";
import { isPathInside } from "@src/config";

/**
 * Resolves a watch path against the work directory and checks that it stays
 * inside it. Relative and absolute input are both normalized, so
 * `<work>/../etc` is rejected, and symlinks are expanded, so a link inside the
 * work directory that points outside it is rejected too.
 *
 * @param watchPath - Path relative to workDir, or absolute
 * @param workDir - Absolute path to the work directory
 * @returns The normalized absolute path
 * @throws If the resolved path lies outside workDir
 */
export function resolveWatchPath(watchPath: string, workDir: string): string {
  const resolved = path.resolve(workDir, watchPath);
  if (!isPathInside(resolved, workDir)) {
    throw new Error(`Path "${watchPath}" resolves outside WORK_DIR`);
  }
  return resolved;
}

/**
 * Returns the path of a reported file relative to the work directory, or
 * `undefined` when it lies outside it (after resolving `..` and symlinks).
 *
 * @param filePath - Absolute path as reported by the watcher
 * @param workDir - Absolute path to the work directory
 * @returns The path relative to workDir, or undefined if it escapes workDir
 */
export function relativeInsideWorkDir(filePath: string, workDir: string): string | undefined {
  const resolved = path.resolve(workDir, filePath);
  if (!isPathInside(resolved, workDir)) return undefined;
  return path.relative(path.resolve(workDir), resolved);
}
