/**
 * Version of the running backend: the root `package.json` version plus the
 * commit it runs from. Read once at startup, so it keeps describing the running
 * code when the checkout changes underneath it.
 *
 * @module
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { AppVersion } from "@shared/appVersion";
import { PROJECT_DIR } from "@src/config";
import pkg from "../package.json";

/** Length of the displayed commit hash. */
const SHORT_COMMIT_LENGTH = 7;

/** File the Docker build writes the commit to (images have no `.git`); empty when none was given. */
const BUILD_COMMIT_FILE = ".build-commit";

/**
 * Determines the short hash of the commit a project directory is on.
 *
 * @param projectDir - Directory holding `.build-commit` (wins when it names a commit) or the `.git`
 *   entry; a repository further up is ignored
 * @returns The short commit hash, or null when it cannot be determined
 */
export function resolveCommit(projectDir: string): string | null {
  const buildCommitFile = path.join(projectDir, BUILD_COMMIT_FILE);
  const buildCommit = existsSync(buildCommitFile) ? readFileSync(buildCommitFile, "utf8").trim() : "";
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
  commit: resolveCommit(PROJECT_DIR),
};
