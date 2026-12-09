import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { WORK_FILE_PREVIEW_MAX_BYTES } from "@shared/workFiles";
import { workFileRoutes } from "./workFiles";

let base: string;
let root: string;
let app: ReturnType<typeof workFileRoutes>;

/** Requests a file. */
function get(query: string) {
  return app.handle(new Request(`http://localhost/api/files?${query}`));
}

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "palim-files-route-"));
  root = path.join(base, "work");
  await mkdir(path.join(root, "out"), { recursive: true });
  await writeFile(path.join(root, "out", "page.html"), "<script>alert(1)</script>");
  await writeFile(path.join(root, "out", "chart.png"), new Uint8Array([137, 80, 78, 71]));
  await writeFile(path.join(base, "secret.txt"), "secret");
  app = workFileRoutes(root);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("GET /api/files", () => {
  test("serves text as text/plain with a sandboxing CSP", async () => {
    const res = await get("path=out/page.html");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("<script>alert(1)</script>");
  });

  test("serves images with their type", async () => {
    const res = await get("path=out/chart.png");
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("content-disposition")).toStartWith("inline;");
  });

  test("downloads as an attachment", async () => {
    const res = await get("path=out/chart.png&download=1");
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="chart.png"; filename*=UTF-8''chart.png`);
  });

  test("refuses paths outside the work dir, links included", async () => {
    await symlink(path.join(base, "secret.txt"), path.join(root, "link.txt"));
    expect((await get("path=../secret.txt")).status).toBe(400);
    expect((await get("path=link.txt")).status).toBe(404);
    expect((await get("path=out")).status).toBe(404);
    expect((await get("path=nope.txt")).status).toBe(404);
    expect((await get("")).status).toBe(400);
  });

  test("refuses previews of large files but downloads them", async () => {
    await writeFile(path.join(root, "big.csv"), new Uint8Array(WORK_FILE_PREVIEW_MAX_BYTES + 1));
    const res = await get("path=big.csv");
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ size: WORK_FILE_PREVIEW_MAX_BYTES + 1 });
    expect((await get("path=big.csv&download=1")).status).toBe(200);
  });
});
