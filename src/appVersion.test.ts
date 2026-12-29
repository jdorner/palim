import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatAppVersion } from "@shared/appVersion";
import { resolveCommit } from "./appVersion";

describe("resolveCommit", () => {
  let repo: string;
  let head: string;

  /** Runs git in the test repository, without the variables a git hook would pass on. */
  function git(...args: string[]): string {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      env,
    });
    if (!result.success) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }

  beforeAll(() => {
    repo = mkdtempSync(path.join(tmpdir(), "palim-version-"));
    git("init", "-q");
    git("-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "--no-verify", "-m", "init");
    head = git("rev-parse", "HEAD");
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  test("returns the short hash of HEAD", () => {
    expect(resolveCommit(repo)).toBe(head.slice(0, 7));
  });

  test("works in a git worktree, where .git is a file", () => {
    const worktree = path.join(repo, "wt");
    git("worktree", "add", "-q", "--detach", worktree);
    expect(resolveCommit(worktree)).toBe(head.slice(0, 7));
  });

  test("reads and shortens the commit written by the Docker build", () => {
    const image = path.join(repo, "image");
    mkdirSync(image);
    writeFileSync(path.join(image, ".build-commit"), "0123456789abcdef\n");
    expect(resolveCommit(image)).toBe("0123456");
  });

  test("returns null when the Docker build got no commit", () => {
    const image = path.join(repo, "image-without-commit");
    mkdirSync(image);
    writeFileSync(path.join(image, ".build-commit"), "\n");
    expect(resolveCommit(image)).toBeNull();
  });

  test("ignores a repository further up", () => {
    const nested = path.join(repo, "nested");
    mkdirSync(nested);
    expect(resolveCommit(nested)).toBeNull();
  });
});

describe("formatAppVersion", () => {
  test("shows the commit only when known", () => {
    expect(formatAppVersion({ number: "0.1.0", commit: "13664cd" })).toBe("0.1.0 (13664cd)");
    expect(formatAppVersion({ number: "0.1.0", commit: null })).toBe("0.1.0");
  });
});
