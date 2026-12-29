/**
 * Version of the running backend: the root `package.json` version plus the
 * commit it runs from. Read once at startup, so it keeps describing the running
 * code when the checkout changes underneath it.
 *
 * @module
 */

import { existsSync } from "node:fs";
import path from "node:path";
import type { AppVersion } from "@shared/appVersion";
import { BUILD_COMMIT, PROJECT_DIR } from "@src/config";
import pkg from "../package.json";

/** Length of the displayed commit hash. */
const SHORT_COMMIT_LENGTH = 7;

/**
 * Determines the short hash of the commit a project directory is on.
 *
 * @param projectDir - Directory holding the `.git` entry; a repository further up is ignored
 * @param buildCommit - Commit given at build time (Docker images have no `.git`); wins when set
 * @returns The short commit hash, or null when it cannot be determined
 */
export function resolveCommit(projectDir: string, buildCommit = ""): string | null {
  if (buildCommit) return buildCommit.slice(0, SHORT_COMMIT_LENGTH);
  const gitDir = path.join(projectDir, ".git");
  if (!existsSync(gitDir)) return null;
  try {
    // An explicit --git-dir also overrides a GIT_DIR inherited from a git hook.
    const result = Bun.spawnSync(["git", `--git-dir=${gitDir}`, "rev-parse", "--verify", "HEAD"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (!result.success) return null;
    return result.stdout.toString().trim().slice(0, SHORT_COMMIT_LENGTH) || null;
  } catch {
    // git is not installed
    return null;
  }
}

/** Version of the running backend. */
export const APP_VERSION: AppVersion = {
  number: pkg.version,
  commit: resolveCommit(PROJECT_DIR, BUILD_COMMIT),
};
