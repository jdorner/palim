/**
 * Tests for the core `http` connection type: auth headers, URL building, and
 * the connection test against a local server.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { httpAuthOf, httpConnectionType, httpUrlOf } from "./httpType";
import type { ResolvedConnection } from "./types";

function connection(
  authMode: string,
  config: Record<string, unknown> = {},
  secrets: Record<string, string> = {},
): ResolvedConnection {
  return { name: "c", type: "http", authMode, config: { baseUrl: "https://api.example.com/v1", ...config }, secrets };
}

describe("httpAuthOf", () => {
  test("none adds nothing", () => {
    expect(httpAuthOf(connection("none"))).toEqual({ headers: {}, query: {} });
  });

  test("bearer sets the Authorization header", () => {
    expect(httpAuthOf(connection("bearer", {}, { token: "t" })).headers).toEqual({ Authorization: "Bearer t" });
  });

  test("basic encodes user name and password", () => {
    const auth = httpAuthOf(connection("basic", { username: "me" }, { password: "pw" }));
    expect(auth.headers.Authorization).toBe(`Basic ${Buffer.from("me:pw").toString("base64")}`);
  });

  test("apiKey goes into a header or the query", () => {
    expect(httpAuthOf(connection("apiKey", { placement: "header", keyName: "X-Key" }, { key: "k" }))).toEqual({
      headers: { "X-Key": "k" },
      query: {},
    });
    expect(httpAuthOf(connection("apiKey", { placement: "query", keyName: "api_key" }, { key: "k" }))).toEqual({
      headers: {},
      query: { api_key: "k" },
    });
  });

  test("a missing secret throws", () => {
    expect(() => httpAuthOf(connection("bearer"))).toThrow('no value for "token"');
  });
});

describe("httpUrlOf", () => {
  test("joins the path to the base URL and adds query parameters", () => {
    expect(httpUrlOf(connection("none"), "/users/1", { a: "b" }).href).toBe("https://api.example.com/v1/users/1?a=b");
    expect(httpUrlOf(connection("none", { baseUrl: "https://x.example/api/" }), "", {}).href).toBe(
      "https://x.example/api/",
    );
  });
});

describe("http connection test", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) =>
        req.headers.get("authorization") === "Bearer good"
          ? new Response("ok")
          : new Response("no", { status: 401, statusText: "Unauthorized" }),
    });
    baseUrl = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => server.stop(true));

  const run = (token: string) =>
    httpConnectionType.test!(connection("bearer", { baseUrl }, { token }), { signal: AbortSignal.timeout(5000) });

  test("succeeds when the server accepts the access data (private base URL host allowed)", async () => {
    expect(await run("good")).toEqual({ ok: true, message: "HTTP 200 OK" });
  });

  test("fails on 401", async () => {
    const result = await run("bad");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("HTTP 401");
  });
});
