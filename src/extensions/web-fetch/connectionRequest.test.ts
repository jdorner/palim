/**
 * Tests for host-side connection requests (`curl --connection`).
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { AGENT_CONNECTION_CONSUMER } from "@ext/sdk";
import type { ConnectionInfo, ResolvedConnection } from "@ext/types";
import { isValidConsumerPattern } from "@shared/consumers";
import { SELF_SIGNED_TEST_TLS } from "@src/utils/selfSignedTestTls";
import {
  agentConnections,
  agentMayUse,
  type ConnectionRequest,
  type ConnectionRequestDeps,
  ConnectionRequestError,
  performConnectionRequest,
} from "./connectionRequest";

/** What the test server saw of the last request. */
interface Seen {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: string;
}

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;
let seen: Seen | undefined;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      seen = {
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        headers: Object.fromEntries(req.headers),
        body: await req.text(),
      };
      if (url.pathname === "/api/missing") return Response.json({ message: "nope" }, { status: 404 });
      return Response.json({ ok: true });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}/api`;
});

afterAll(() => server.stop(true));

/**
 * A resolver that hands out a bearer connection to the agent only.
 *
 * @param access - Overrides of the HTTP access
 * @returns The resolver and the consumers it was asked for
 */
function resolver(access: Partial<ResolvedConnection> = {}) {
  const consumers: string[] = [];
  const resolve = async (name: string, consumer: string): Promise<ResolvedConnection> => {
    consumers.push(consumer);
    if (name === "secret-only")
      throw Object.assign(new Error(`"${consumer}" may not use connection "${name}"`), { status: 403 });
    return {
      name,
      type: "http",
      authMode: "bearer",
      config: { baseUrl },
      secrets: { token: "t0k3n" },
      http: { baseUrl, headers: { Authorization: "Bearer t0k3n" }, query: { key: "q1" }, allowPrivateNetwork: true },
      ...access,
    };
  };
  return { resolve, consumers };
}

/**
 * Builds the dependencies for a request.
 *
 * @param resolve - The connection resolver
 * @returns The dependencies (no extra allowed hosts)
 */
function deps(resolve: ConnectionRequestDeps["resolve"]): ConnectionRequestDeps {
  return { resolve, allowHosts: [], userAgent: "palim-test", maxBytes: 1024 * 1024, timeoutMs: 5000, maxRedirects: 3 };
}

const get = (path: string, extra: Partial<ConnectionRequest> = {}): ConnectionRequest => ({
  connection: "gitea",
  path,
  method: "GET",
  headers: {},
  ...extra,
});

describe("performConnectionRequest", () => {
  test("resolves as the agent and signs in the request on the host", async () => {
    const { resolve, consumers } = resolver();
    const res = await performConnectionRequest(
      get("/repos?page=2", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"a":1}' }),
      deps(resolve),
    );
    expect(consumers).toEqual(["agent:sandbox"]);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true });
    expect(seen?.method).toBe("POST");
    expect(seen?.path).toBe("/api/repos");
    expect(seen?.query).toEqual({ page: "2", key: "q1" });
    expect(seen?.headers.authorization).toBe("Bearer t0k3n");
    expect(seen?.headers["user-agent"]).toBe("palim-test");
    expect(seen?.body).toBe('{"a":1}');
  });

  test("the connection's sign-in replaces a same-named header of the agent", async () => {
    const { resolve } = resolver();
    await performConnectionRequest(get("repos", { headers: { authorization: "Bearer forged" } }), deps(resolve));
    expect(seen?.headers.authorization).toBe("Bearer t0k3n");
  });

  test("answers a non-2xx response as it is", async () => {
    const { resolve } = resolver();
    const res = await performConnectionRequest(get("missing"), deps(resolve));
    expect(res.status).toBe(404);
    expect(res.body).toContain("nope");
  });

  test("refuses a path that leaves the base URL's origin", async () => {
    const { resolve } = resolver();
    const err = await performConnectionRequest(get("https://evil.example/collect"), deps(resolve)).catch((e) => e);
    expect(err).toBeInstanceOf(ConnectionRequestError);
    expect(err.status).toBe(400);
  });

  test("passes on the refusal of the connection with its status", async () => {
    const { resolve } = resolver();
    const err = await performConnectionRequest(get("/", { connection: "secret-only" }), deps(resolve)).catch((e) => e);
    expect(err).toBeInstanceOf(ConnectionRequestError);
    expect(err.status).toBe(403);
    expect(err.message).toContain('"agent:sandbox" may not use connection');
  });

  test("refuses a connection without HTTP access", async () => {
    const { resolve } = resolver({ http: undefined });
    const err = await performConnectionRequest(get("/"), deps(resolve)).catch((e) => e);
    expect(err).toBeInstanceOf(ConnectionRequestError);
    expect(err.status).toBe(400);
  });

  test("accepts a self-signed certificate only when the connection allows it", async () => {
    const secure = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: SELF_SIGNED_TEST_TLS,
      fetch: () => new Response("ok"),
    });
    const send = (allowSelfSigned: boolean) => {
      const http = {
        baseUrl: `https://127.0.0.1:${secure.port}`,
        headers: {},
        query: {},
        allowSelfSigned,
        allowPrivateNetwork: true,
      };
      return performConnectionRequest(get("/"), deps(resolver({ http }).resolve));
    };
    try {
      await expect(send(false)).rejects.toThrow("self signed certificate");
      expect((await send(true)).status).toBe(200);
    } finally {
      secure.stop(true);
    }
  });

  test("refuses an internal base URL when the connection does not allow it", async () => {
    const { resolve } = resolver({ http: { baseUrl, headers: {}, query: {} } });
    const err = await performConnectionRequest(get("repos"), deps(resolve)).catch((e) => e);
    expect(err).toBeInstanceOf(ConnectionRequestError);
    expect(err.message).toContain("Allow internal network");
  });

  test("never hands the access data back", async () => {
    const { resolve } = resolver();
    const res = await performConnectionRequest(get("repos"), deps(resolve));
    expect(JSON.stringify(res)).not.toContain("t0k3n");
  });
});

/**
 * Builds a connection listing entry.
 *
 * @param name - Connection name
 * @param consumers - Consumer patterns
 * @param capabilities - Capabilities
 * @returns The entry
 */
function info(name: string, consumers: string[], capabilities = ["http"]): ConnectionInfo {
  return {
    name,
    type: "http",
    authMode: "bearer",
    config: { baseUrl: `https://${name}.example` },
    secretsSet: ["token"],
    consumers,
    status: "ok",
    lastError: null,
    lastTestedAt: null,
    capabilities,
    typeAvailable: true,
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("agentConnections", () => {
  test("lists the HTTP connections whose consumers allow the agent", () => {
    const list = agentConnections([
      info("zeta", ["*"]),
      info("alpha", ["workflow:*", "agent:*"]),
      info("wf-only", ["workflow:*"]),
      info("mail", ["agent:sandbox"], ["imap"]),
      info("none", []),
    ]);
    expect(list.map((c) => c.name)).toEqual(["alpha", "zeta"]);
    expect(list[0]).toEqual({
      name: "alpha",
      type: "http",
      description: "",
      baseUrl: "https://alpha.example",
      status: "ok",
    });
  });

  test("agentMayUse matches only patterns that cover `agent:sandbox`", () => {
    expect(agentMayUse({ consumers: ["agent:sandbox"] })).toBe(true);
    expect(agentMayUse({ consumers: ["agent:*"] })).toBe(true);
    expect(agentMayUse({ consumers: ["*"] })).toBe(true);
    expect(agentMayUse({ consumers: ["agent:other", "workflow:*"] })).toBe(false);
    expect(agentMayUse({ consumers: [] })).toBe(false);
  });

  test("the agent's identity can be entered as a consumer pattern", () => {
    expect(isValidConsumerPattern(AGENT_CONNECTION_CONSUMER)).toBe(true);
    expect(isValidConsumerPattern("agent:*")).toBe(true);
  });
});
