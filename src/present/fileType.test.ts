import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PresentEntry } from "@shared/present";
import type { CommandContext } from "just-bash";
import { buildPresentCommand } from "./command";
import { registerFilePresentType } from "./fileType";

let root: string;
let unregister: () => void;
let buffer: PresentEntry[];

/** Runs `present` in a shell whose working directory is `cwd`. */
function present(cwd: string, ...args: string[]) {
  return buildPresentCommand(buffer)(args, { cwd } as CommandContext);
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "palim-filecard-"));
  await mkdir(path.join(root, "reports"));
  await writeFile(path.join(root, "reports", "q3.csv"), "a,b\n1,2\n");
  await writeFile(path.join(root, "scan.pdf"), "%PDF");
  buffer = [];
  unregister = registerFilePresentType(root);
});

afterEach(async () => {
  unregister();
  await rm(root, { recursive: true, force: true });
});

describe("file card type", () => {
  test("stores the path relative to the work dir and summarizes it", async () => {
    const result = await present("/home/user/work/reports", "file", "q3.csv");
    expect(result.exitCode).toBe(0);
    expect(buffer).toEqual([
      { v: 1, type: "file", ref: "reports/q3.csv", summary: "File reports/q3.csv (table, 8 B)" },
    ]);
  });

  test("accepts absolute sandbox paths and labels other files by extension", async () => {
    const result = await present("/", "file", "/home/user/work/scan.pdf");
    expect(result.exitCode).toBe(0);
    expect(buffer[0]?.ref).toBe("scan.pdf");
    expect(buffer[0]?.summary).toBe("File scan.pdf (PDF, 4 B)");
  });

  test("refuses missing files, directories and paths outside the work dir", async () => {
    expect((await present("/home/user/work", "file", "nope.png")).stderr).toContain("File not found: nope.png");
    expect((await present("/home/user/work", "file", "reports")).stderr).toContain("is a directory");
    expect((await present("/home/user/work", "file", "/etc/passwd")).stderr).toContain("not inside the work directory");
    expect(buffer).toEqual([]);
  });

  test("takes no --data", async () => {
    expect((await present("/home/user/work", "file", "scan.pdf", "--data", "{}")).stderr).toContain("takes no --data");
  });
});
