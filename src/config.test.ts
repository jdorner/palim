import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertDirectoryLayout, isPathInside, resolveConfigPath } from "@src/config";

const root = mkdtempSync(join(tmpdir(), "palim-config-test-"));

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("isPathInside", () => {
  test("detects equal and nested paths", () => {
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(join(root, "a", "b"), root)).toBe(true);
  });

  test("rejects siblings and parents, including name prefixes", () => {
    expect(isPathInside(`${root}-other`, root)).toBe(false);
    expect(isPathInside(join(root, ".."), root)).toBe(false);
    expect(isPathInside(join(root, "work"), join(root, "work", "sub"))).toBe(false);
  });

  test("resolves symlinks for paths that do not exist yet", () => {
    const work = join(root, "work");
    mkdirSync(work);
    const link = join(root, "link");
    symlinkSync(work, link);
    expect(isPathInside(join(link, ".palim", "extensions"), work)).toBe(true);
    expect(isPathInside(join(work, "x"), link)).toBe(true);
  });
});

describe("resolveConfigPath", () => {
  test("expands a leading ~/ to the home directory", () => {
    expect(resolveConfigPath("~/palim/data", "/project", "DATA_DIR", "/home/u")).toBe("/home/u/palim/data");
  });

  test("expands a bare ~ to the home directory", () => {
    expect(resolveConfigPath("~", "/project", "DATA_DIR", "/home/u")).toBe("/home/u");
  });

  test("resolves relative paths against the base directory", () => {
    expect(resolveConfigPath(".work/.palim", "/project", "DATA_DIR", "/home/u")).toBe("/project/.work/.palim");
  });

  test("keeps absolute paths and normalizes them", () => {
    expect(resolveConfigPath("/data/palim/", "/project", "DATA_DIR", "/home/u")).toBe("/data/palim");
  });

  test("does not expand ~ inside a path or ~user", () => {
    expect(resolveConfigPath("~other/x", "/project", "DATA_DIR", "/home/u")).toBe("/project/~other/x");
  });

  test("throws when ~ is used without a home directory", () => {
    expect(() => resolveConfigPath("~/x", "/project", "DATA_DIR", "")).toThrow("DATA_DIR uses ~ but $HOME is not set");
  });
});

describe("assertDirectoryLayout", () => {
  const project = join(root, "layout", "project");

  test("accepts the defaults and fully separate directories", () => {
    // Defaults: <project>/.work and <project>/.palim
    expect(() =>
      assertDirectoryLayout({ workDir: join(project, ".work"), dataDir: join(project, ".palim"), projectDir: project }),
    ).not.toThrow();
    expect(() =>
      assertDirectoryLayout({
        workDir: join(root, "layout", "work"),
        dataDir: join(root, "layout", "data"),
        projectDir: project,
      }),
    ).not.toThrow();
  });

  test.each([
    ["DATA_DIR inside AGENT_WORK_DIR", join(root, "layout", "work"), join(root, "layout", "work", "data"), "DATA_DIR"],
    ["AGENT_WORK_DIR equal to DATA_DIR", join(root, "layout", "same"), join(root, "layout", "same"), "DATA_DIR"],
    [
      "AGENT_WORK_DIR inside DATA_DIR/extensions",
      join(root, "layout", "data", "extensions", "work"),
      join(root, "layout", "data"),
      "AGENT_WORK_DIR",
    ],
    ["AGENT_WORK_DIR equal to the project", project, join(root, "layout", "data"), "project directory"],
    [
      "AGENT_WORK_DIR containing the project",
      join(root, "layout"),
      join(root, "elsewhere", "data"),
      "project directory",
    ],
    // The default DATA_DIR lies in the project, so this is also how it gets checked.
    [
      "AGENT_WORK_DIR containing the default DATA_DIR",
      join(root, "layout"),
      join(project, ".palim"),
      "project directory",
    ],
  ])("rejects %s", (_, workDir, dataDir, mentions) => {
    expect(() => assertDirectoryLayout({ workDir, dataDir, projectDir: project })).toThrow(mentions);
  });
});

describe("IS_DEV", () => {
  /** Loads src/config.ts in a fresh process (no .env auto-loading) and reports IS_DEV. */
  async function isDevWith(nodeEnv: string | undefined): Promise<string> {
    const dir = mkdtempSync(join(root, "is-dev-"));
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      AGENT_WORK_DIR: join(dir, "work"),
      DATA_DIR: join(dir, "data"),
    };
    if (nodeEnv !== undefined) env.NODE_ENV = nodeEnv;
    const configPath = join(import.meta.dir, "config.ts");
    const proc = Bun.spawn(
      ["bun", "-e", `const c = await import(${JSON.stringify(configPath)}); console.log(c.IS_DEV)`],
      {
        cwd: dir,
        env,
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    await proc.exited;
    if (!out.trim()) throw new Error(err);
    return out.trim();
  }

  test.each([
    ["unset", undefined, "false"],
    ["production", "production", "false"],
    ["test", "test", "false"],
    ["development", "development", "true"],
  ])("NODE_ENV %s: true only for exactly development", async (_, nodeEnv, expected) => {
    expect(await isDevWith(nodeEnv)).toBe(expected);
  });
});
