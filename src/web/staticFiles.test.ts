/**
 * Tests for serving the built apps and their cache headers.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Elysia } from "elysia";
import { compression } from "./compression";
import { staticFiles } from "./staticFiles";

const IMMUTABLE = "public, max-age=31536000, immutable";

let dir: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "palim-static-"));
  await Bun.write(path.join(dir, "index.html"), "<p>old</p>");
  await Bun.write(path.join(dir, "theme.js"), "1");
  await Bun.write(path.join(dir, "favicon.svg"), "<svg/>");
  await Bun.write(path.join(dir, "assets", "index-abc123.js"), "x");
});

afterAll(() => rm(dir, { recursive: true, force: true }));

describe.each(["", "/portal"])("staticFiles at %p", (prefix) => {
  /** The app like in the server: compression in front, another route behind. */
  const build = async () =>
    new Elysia()
      .use(compression())
      .use(await staticFiles(dir, prefix))
      .get("/api/other", () => "other");

  const get = async (url: string, headers: Record<string, string> = {}) =>
    (await build()).handle(new Request(`http://localhost${url}`, { headers }));

  test.each([
    ["/", "no-cache"],
    ["/index.html", "no-cache"],
    ["/theme.js", "no-cache"],
    ["/favicon.svg", "public, max-age=86400"],
    ["/assets/index-abc123.js", IMMUTABLE],
  ])("sends %s with its cache header", async (file, expected) => {
    const res = await get(prefix + file);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe(expected);
  });

  test("does not let browsers cache missing files", async () => {
    const res = await get(`${prefix}/assets/index-old.js`);
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBeNull();
  });

  test("leaves other routes alone", async () => {
    expect((await get("/api/other")).headers.get("cache-control")).toBeNull();
  });

  test("sends a rebuilt index.html without a restart", async () => {
    const app = await build();
    const load = (headers: Record<string, string> = {}) =>
      app.handle(new Request(`http://localhost${prefix}/`, { headers }));
    await Bun.write(path.join(dir, "index.html"), "<p>old</p>");
    const first = await load();
    expect(await first.text()).toBe("<p>old</p>");

    await Bun.write(path.join(dir, "index.html"), "<p>new</p>");
    const etag = first.headers.get("etag");
    const second = await load(etag ? { "if-none-match": etag } : {});
    expect(second.status).toBe(200);
    expect(await second.text()).toBe("<p>new</p>");
  });
});

describe("staticFiles without a build", () => {
  test("serves nothing instead of failing, so the API still starts", async () => {
    const app = new Elysia().use(await staticFiles(path.join(dir, "missing"))).get("/api/health", () => "ok");
    expect((await app.handle(new Request("http://localhost/api/health"))).status).toBe(200);
    expect((await app.handle(new Request("http://localhost/index.html"))).status).toBe(404);
  });
});
