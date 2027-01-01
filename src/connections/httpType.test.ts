/**
 * Tests for the core `http` connection type: auth headers, URL building, and
 * the connection test against a local server.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SELF_SIGNED_TEST_TLS } from "@src/utils/selfSignedTestTls";
import { httpAccessOf, httpAuthOf, httpConnectionType } from "./httpType";
import { connectionUrl } from "./httpUrl";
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

describe("connectionUrl", () => {
  test("joins the path to the base URL and adds query parameters", () => {
    expect(connectionUrl("https://api.example.com/v1", "/users/1", { a: "b" }).href).toBe(
      "https://api.example.com/v1/users/1?a=b",
    );
    expect(connectionUrl("https://x.example/api/", "").href).toBe("https://x.example/api/");
    expect(connectionUrl("https://x.example/api", "items?page=2").href).toBe("https://x.example/api/items?page=2");
  });

  test("refuses a path that leads to another origin", () => {
    expect(() => connectionUrl("https://api.example.com", "https://evil.example/x")).toThrow("leads away");
    expect(() => connectionUrl("https://api.example.com", "http://api.example.com/x")).toThrow("leads away");
    // A protocol-relative path loses its leading slashes and stays on the base origin.
    expect(connectionUrl("https://api.example.com", "//evil.example/x").host).toBe("api.example.com");
  });
});

describe("httpAccessOf", () => {
  test("returns the base URL with the auth", () => {
    expect(httpAccessOf(connection("bearer", {}, { token: "t" }))).toEqual({
      baseUrl: "https://api.example.com/v1",
      headers: { Authorization: "Bearer t" },
      query: {},
    });
  });

  test("passes on allowSelfSigned only when it is switched on", () => {
    expect(httpAccessOf(connection("none", { allowSelfSigned: true })).allowSelfSigned).toBe(true);
    expect(httpAccessOf(connection("none", { allowSelfSigned: false }))).not.toHaveProperty("allowSelfSigned");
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
    httpConnectionType.test!(connection("bearer", { baseUrl, allowPrivateNetwork: true }, { token }), {
      signal: AbortSignal.timeout(5000),
    });

  test("succeeds when the server accepts the access data (internal network allowed)", async () => {
    expect(await run("good")).toEqual({ ok: true, message: "HTTP 200 OK" });
  });

  test("refuses an internal base URL unless the connection allows the internal network", async () => {
    await expect(
      httpConnectionType.test!(connection("none", { baseUrl }), { signal: AbortSignal.timeout(5000) }),
    ).rejects.toThrow("Allow internal network");
  });

  test("fails on 401", async () => {
    const result = await run("bad");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("HTTP 401");
  });

  test("accepts a self-signed certificate only with allowSelfSigned", async () => {
    const secure = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: SELF_SIGNED_TEST_TLS,
      fetch: () => new Response("ok"),
    });
    const probe = (allowSelfSigned: boolean) =>
      httpConnectionType.test!(
        connection("none", { baseUrl: `https://127.0.0.1:${secure.port}`, allowSelfSigned, allowPrivateNetwork: true }),
        {
          signal: AbortSignal.timeout(5000),
        },
      );
    try {
      await expect(probe(false)).rejects.toThrow("self signed certificate");
      expect(await probe(true)).toEqual({ ok: true, message: "HTTP 200 OK" });
    } finally {
      secure.stop(true);
    }
  });
});
