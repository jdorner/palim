import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findWorkFile, sandboxPathToWorkPath } from "./workFiles";

let base: string;
let root: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "palim-workfiles-"));
  root = path.join(base, "work");
  await mkdir(path.join(root, "reports"), { recursive: true });
  await writeFile(path.join(root, "reports", "q3.csv"), "a,b\n1,2\n");
  await writeFile(path.join(base, "outside.txt"), "secret");
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("findWorkFile", () => {
  test("finds a file inside the work dir", async () => {
    const found = await findWorkFile(root, "reports/q3.csv");
    expect("problem" in found).toBe(false);
    if (!("problem" in found)) {
      expect(found.relPath).toBe("reports/q3.csv");
      expect(found.size).toBe(8);
    }
  });

  test("refuses paths that climb out", async () => {
    expect(await findWorkFile(root, "../outside.txt")).toEqual({ problem: "invalid" });
  });

  test("refuses links that point outside", async () => {
    await symlink(path.join(base, "outside.txt"), path.join(root, "link.txt"));
    await symlink(base, path.join(root, "up"));
    expect(await findWorkFile(root, "link.txt")).toEqual({ problem: "not_found" });
    expect(await findWorkFile(root, "up/outside.txt")).toEqual({ problem: "not_found" });
  });

  test("follows links that stay inside", async () => {
    await symlink(path.join(root, "reports", "q3.csv"), path.join(root, "latest.csv"));
    const found = await findWorkFile(root, "latest.csv");
    expect("problem" in found).toBe(false);
  });

  test("tells missing files and directories apart", async () => {
    expect(await findWorkFile(root, "nope.txt")).toEqual({ problem: "not_found" });
    expect(await findWorkFile(root, "reports")).toEqual({ problem: "not_a_file" });
  });
});

describe("sandboxPathToWorkPath", () => {
  const work = "/home/user/work";

  test("resolves relative and absolute paths", () => {
    expect(sandboxPathToWorkPath(work, work, "a.png")).toBe("a.png");
    expect(sandboxPathToWorkPath(work, `${work}/reports`, "q3.csv")).toBe("reports/q3.csv");
    expect(sandboxPathToWorkPath(work, "/", `${work}/reports/q3.csv`)).toBe("reports/q3.csv");
    expect(sandboxPathToWorkPath(work, `${work}/reports`, "../a.png")).toBe("a.png");
  });

  test("refuses paths outside the work dir", () => {
    expect(sandboxPathToWorkPath(work, work, "../skills/x.md")).toBeNull();
    expect(sandboxPathToWorkPath(work, work, "/etc/passwd")).toBeNull();
    expect(sandboxPathToWorkPath(work, work, ".")).toBeNull();
    expect(sandboxPathToWorkPath(work, work, "/home/user/workshop/x")).toBeNull();
  });
});
