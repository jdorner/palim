/**
 * Tests for the request body cap that {@link startWebServer} sets.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { PORTAL_UPLOAD_MAX_MB } from "@shared/portal";
import { MAX_REQUEST_BODY_BYTES } from "@src/config";
import { Elysia } from "elysia";
import { startWebServer } from "./server";

describe("startWebServer request body cap", () => {
  let app: { stop(closeActiveConnections?: boolean): Promise<unknown> } | undefined;

  afterEach(async () => {
    await app?.stop(true);
    app = undefined;
  });

  test("answers 413 for a body over the cap and accepts one under it", async () => {
    const server = new Elysia().post("/echo", ({ body }) => ({ size: String(body).length }));
    app = server;
    startWebServer(server, { hostname: "127.0.0.1", port: 0, maxRequestBodySize: 1024 });
    const url = `${server.server?.url.href}echo`;

    const small = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "a".repeat(512),
    });
    const large = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "a".repeat(4096),
    });

    expect(small.status).toBe(200);
    expect(large.status).toBe(413);
  });

  test("the default cap fits the largest portal upload with its form fields", () => {
    expect(MAX_REQUEST_BODY_BYTES).toBeGreaterThan(PORTAL_UPLOAD_MAX_MB * 1024 * 1024 + 1024 * 1024);
  });
});
