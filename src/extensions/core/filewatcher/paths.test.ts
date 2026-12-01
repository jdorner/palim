import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relativeInsideWorkDir, resolveWatchPath } from "./paths";

const root = mkdtempSync(join(tmpdir(), "palim-filewatcher-paths-"));
const work = join(root, "work");
mkdirSync(join(work, "a"), { recursive: true });
mkdirSync(join(root, "work-other"));
symlinkSync(root, join(work, "escape"));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("resolveWatchPath", () => {
  test("accepts the work directory itself and paths below it", () => {
    expect(resolveWatchPath(".", work)).toBe(work);
    expect(resolveWatchPath(work, work)).toBe(work);
    expect(resolveWatchPath("a", work)).toBe(join(work, "a"));
    expect(resolveWatchPath(`${work}/a/../a`, work)).toBe(join(work, "a"));
    expect(resolveWatchPath("inbox/not-yet", work)).toBe(join(work, "inbox", "not-yet"));
  });

  test("rejects absolute paths that climb out with ..", () => {
    expect(() => resolveWatchPath(`${work}/../../../etc`, work)).toThrow("outside WORK_DIR");
    expect(() => resolveWatchPath(`${work}/a/../../x`, work)).toThrow("outside WORK_DIR");
  });

  test("rejects relative escapes, foreign absolute paths and sibling prefixes", () => {
    expect(() => resolveWatchPath("../", work)).toThrow("outside WORK_DIR");
    expect(() => resolveWatchPath("/etc", work)).toThrow("outside WORK_DIR");
    expect(() => resolveWatchPath(`${work}-other`, work)).toThrow("outside WORK_DIR");
  });

  test("rejects symlinks that point outside the work directory", () => {
    expect(() => resolveWatchPath("escape", work)).toThrow("outside WORK_DIR");
    expect(() => resolveWatchPath("escape/work-other", work)).toThrow("outside WORK_DIR");
  });

  test("accepts file names that merely start with two dots", () => {
    expect(resolveWatchPath("..inbox", work)).toBe(join(work, "..inbox"));
  });
});

describe("relativeInsideWorkDir", () => {
  test("returns the path relative to the work directory", () => {
    expect(relativeInsideWorkDir(join(work, "a", "f.txt"), work)).toBe(join("a", "f.txt"));
    expect(relativeInsideWorkDir(work, work)).toBe("");
  });

  test("returns undefined for files outside the work directory", () => {
    expect(relativeInsideWorkDir(`${work}/../../etc/passwd`, work)).toBeUndefined();
    expect(relativeInsideWorkDir(join(`${work}-other`, "f.txt"), work)).toBeUndefined();
    expect(relativeInsideWorkDir(join(work, "escape", "work-other", "f.txt"), work)).toBeUndefined();
  });
});
