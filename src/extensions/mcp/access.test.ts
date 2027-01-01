/**
 * Tests for the access of HTTP and SSE servers: their own URL and headers, or
 * a connection's (resolved as `ext:mcp`, path relative to its address, its
 * headers winning), and the checks of a connection before it is used.
 */

import { describe, expect, test } from "bun:test";
import type { ConnectionInfo, ExtensionContext, ResolvedConnection } from "@ext/types";
import { connectionProblem, createHttpAccessResolver, MCP_CONSUMER } from "./access";
import type { McpServerDefinition, TransportConfig } from "./types";

/** A fake `ctx.connections` with one connection. */
function fakeConnections(info: Partial<ConnectionInfo> = {}) {
  const resolves: Array<{ name: string; consumer: string }> = [];
  const connection = {
    name: "remote",
    type: "mcp",
    capabilities: ["http"],
    typeAvailable: true,
    consumers: [MCP_CONSUMER],
    ...info,
  } as ConnectionInfo;
  const ctx = {
    connections: {
      list: () => [connection],
      get: (name: string) => (name === connection.name ? connection : null),
      resolve: async (name: string, options: { consumer: string }): Promise<ResolvedConnection> => {
        resolves.push({ name, consumer: options.consumer });
        return {
          name,
          type: "mcp",
          authMode: "authorizationCode",
          config: {},
          secrets: {},
          http: {
            baseUrl: "https://mcp.example/v1",
            headers: { Authorization: "Bearer at-1" },
            query: { key: "k" },
          },
        };
      },
    },
  } as unknown as Pick<ExtensionContext, "connections">;
  return { ctx, resolves };
}

/** An HTTP server definition. */
function server(config: TransportConfig): McpServerDefinition {
  return {
    name: "srv",
    type: "streamable-http",
    config,
    enabled: true,
    toolsHash: null,
    lastSyncedAt: null,
    lastError: null,
  };
}

describe("createHttpAccessResolver", () => {
  test("a server without connection uses its own URL and headers", async () => {
    const { ctx, resolves } = fakeConnections();
    const access = await createHttpAccessResolver(ctx)(
      server({ url: "https://own.example/mcp", headers: { "X-Key": "v" } }),
    );
    expect(access.url.href).toBe("https://own.example/mcp");
    expect(access.headers).toEqual({ "X-Key": "v" });
    expect(access).not.toHaveProperty("allowPrivateNetwork");
    expect(resolves).toEqual([]);
  });

  test("the internal network comes from the server's own setting, or from the connection", async () => {
    const resolve = createHttpAccessResolver(fakeConnections().ctx);
    expect((await resolve(server({ url: "http://nas.lan", allowPrivateNetwork: true }))).allowPrivateNetwork).toBe(
      true,
    );
    // The connection of the fake does not allow it, so the server's own value must not count.
    const access = await resolve(server({ connection: "remote", allowPrivateNetwork: true }));
    expect(access).not.toHaveProperty("allowPrivateNetwork");
  });

  test("a server with a connection uses its address, query and headers, resolved as ext:mcp", async () => {
    const { ctx, resolves } = fakeConnections();
    const resolve = createHttpAccessResolver(ctx);

    const base = await resolve(server({ connection: "remote", headers: { authorization: "old", "X-Extra": "1" } }));
    expect(base.url.href).toBe("https://mcp.example/v1?key=k");
    expect(base.headers).toEqual({ "X-Extra": "1", Authorization: "Bearer at-1" });
    expect(resolves).toEqual([{ name: "remote", consumer: "ext:mcp" }]);

    const path = await resolve(server({ connection: "remote", url: "mcp" }));
    expect(path.url.href).toBe("https://mcp.example/v1/mcp?key=k");

    const away = await resolve(server({ connection: "remote", url: "https://other.example/mcp" })).catch((e) => e);
    expect(away).toBeInstanceOf(Error);
  });
});

describe("connectionProblem", () => {
  test("accepts a fitting connection and explains every misfit", () => {
    expect(connectionProblem(fakeConnections().ctx, "remote")).toBeNull();
    expect(connectionProblem(fakeConnections({ consumers: ["ext:*"] }).ctx, "remote")).toBeNull();
    expect(connectionProblem(fakeConnections().ctx, "missing")).toContain("does not exist");
    expect(connectionProblem(fakeConnections({ typeAvailable: false }).ctx, "remote")).toContain("not available");
    expect(connectionProblem(fakeConnections({ capabilities: ["imap"] }).ctx, "remote")).toContain('"http"');
    expect(connectionProblem(fakeConnections({ consumers: ["workflow:*"] }).ctx, "remote")).toContain("ext:mcp");
  });
});
