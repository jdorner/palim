/**
 * Tests for the portal upload store: names, limits, and expiry.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type FormSpec, formFields } from "@shared/forms";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import { MAX_PENDING_FILES, PortalUploads, sanitizeUploadName, type UploadTarget } from "./uploads";

const form: FormSpec = {
  version: 1,
  schema: { properties: { a: { type: "object", format: "file" }, b: { type: "object", format: "file" } } },
};
const [fieldA] = formFields(form);
const target: UploadTarget = { kind: "task", id: "t1" };

describe("PortalUploads", () => {
  let ctx: TestDb;
  let root: string;
  let clock: number;
  let uploads: PortalUploads;

  beforeEach(async () => {
    ctx = createTestDb();
    root = await mkdtemp(path.join(tmpdir(), "palim-uploads-"));
    clock = 1_000_000;
    uploads = new PortalUploads({
      db: ctx.db as never,
      dir: path.join(root, "pending"),
      workDir: path.join(root, "work"),
      now: () => clock,
    });
  });

  afterEach(async () => {
    ctx.sqlite.close();
    await rm(root, { recursive: true, force: true });
  });

  const add = (user = "u1") => uploads.add(user, target, fieldA!, new File(["x"], "a.txt", { type: "text/plain" }));
  const pending = () => readdir(path.join(root, "pending"));

  test("an upload only counts for its own target and field", async () => {
    const { id } = await add();
    const inField = await uploads.resolve("u1", target, form, { a: null, b: { id } });
    expect(inField).toEqual({ ok: false, errors: [{ path: "/b", code: "file" }] });
    const elsewhere = await uploads.resolve("u1", { kind: "workflow", id: "t1" }, form, { a: { id }, b: null });
    expect(elsewhere.ok).toBe(false);
    expect((await uploads.resolve("u1", target, form, { a: { id }, b: null })).ok).toBe(true);
  });

  test("rollback keeps the upload, commit removes it", async () => {
    const { id } = await add();
    const first = await uploads.resolve("u1", target, form, { a: { id }, b: null });
    if (!first.ok) throw new Error("expected files");
    const copy = Bun.file(path.join(root, "work", (first.data.a as { path: string }).path));
    expect(await copy.text()).toBe("x");
    await first.rollback();
    expect(await copy.exists()).toBe(false);
    expect(await pending()).toEqual([id]);

    const second = await uploads.resolve("u1", target, form, { a: { id }, b: null });
    if (!second.ok) throw new Error("expected files");
    await second.commit();
    expect(await pending()).toEqual([]);
  });

  test("limits the waiting files per user, also for parallel uploads", async () => {
    const results = await Promise.allSettled(Array.from({ length: MAX_PENDING_FILES + 5 }, () => add()));
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(5);
    expect(await pending()).toHaveLength(MAX_PENDING_FILES);
    await add("u2");
  });

  test("cleanup deletes expired uploads and stray files", async () => {
    const old = await add();
    clock += 24 * 60 * 60 * 1000;
    const recent = await add();
    await Bun.write(path.join(root, "pending", "stray"), "x");
    clock += 1;
    expect(await uploads.cleanup()).toBe(1);
    expect(await pending()).toEqual([recent.id]);
    expect(await uploads.discard("u1", target, old.id)).toBe(false);
  });
});

describe("sanitizeUploadName", () => {
  test("keeps a plain name and strips directories and odd characters", () => {
    expect(sanitizeUploadName("Beleg 2026-10.jpg")).toBe("Beleg 2026-10.jpg");
    expect(sanitizeUploadName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeUploadName("C:\\Users\\me\\photo.png")).toBe("photo.png");
    expect(sanitizeUploadName("..")).toBe("upload");
    expect(sanitizeUploadName(".hidden")).toBe("hidden");
    expect(sanitizeUploadName("a/b:c*d.png")).toBe("b_c_d.png");
    expect(sanitizeUploadName(`x.${"a".repeat(119)}`)).toBe("a".repeat(119));
  });
});
