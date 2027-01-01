/**
 * Tests for the HTTP transports of the MCP client manager: TLS handling, and
 * which addresses they may reach.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SELF_SIGNED_TEST_TLS } from "@src/utils/selfSignedTestTls";
import type { Logger } from "logging";
import { createClientManager } from "./clientManager";
import type { McpServerDefinition } from "./types";

const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;

const definition: McpServerDefinition = {
  name: "srv",
  type: "streamable-http",
  config: { connection: "c" },
  enabled: true,
  toolsHash: null,
  lastSyncedAt: null,
  lastError: null,
};

describe("self-signed MCP servers", () => {
  let server: ReturnType<typeof Bun.serve>;
  let url: URL;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: SELF_SIGNED_TEST_TLS,
      async fetch(req) {
        if (req.method !== "POST") return new Response(null, { status: 405 });
        const message = (await req.json()) as { id?: number; method: string; params?: { protocolVersion?: string } };
        if (message.id === undefined) return new Response(null, { status: 202 });
        const result =
          message.method === "initialize"
            ? {
                protocolVersion: message.params?.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: "test", version: "1.0.0" },
              }
            : { tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object" } }] };
        return Response.json({ jsonrpc: "2.0", id: message.id, result });
      },
    });
    url = new URL(`https://127.0.0.1:${server.port}/mcp`);
  });

  afterAll(() => {
    server.stop(true);
  });

  test("connects only when the access allows it, and reconnects when that changes", async () => {
    let allowSelfSigned = false;
    const manager = createClientManager(logger, async () => ({
      url,
      headers: {},
      allowSelfSigned,
      allowPrivateNetwork: true,
    }));
    try {
      await expect(manager.listTools(definition)).rejects.toThrow("self signed certificate");
      allowSelfSigned = true;
      expect((await manager.listTools(definition)).map((tool) => tool.name)).toEqual(["ping"]);
      allowSelfSigned = false;
      await expect(manager.listTools(definition)).rejects.toThrow("self signed certificate");
    } finally {
      await manager.shutdown();
    }
  });
});

describe("internal MCP servers", () => {
  let server: ReturnType<typeof Bun.serve>;
  let hits: string[] = [];

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        hits.push(`${req.method} ${new URL(req.url).pathname}`);
        return new Response("internal", { status: 404 });
      },
    });
  });

  afterAll(() => {
    server.stop(true);
  });

  for (const type of ["streamable-http", "sse"] as const) {
    test(`${type}: nothing reaches an internal address unless it is allowed`, async () => {
      let allowPrivateNetwork = false;
      // By name: the check looks at the address, not at the spelling.
      const url = new URL(`http://localhost:${server.port}/mcp`);
      const manager = createClientManager(logger, async () => ({ url, headers: {}, allowPrivateNetwork }));
      hits = [];
      try {
        await expect(manager.listTools({ ...definition, type })).rejects.toThrow("Allow internal network");
        expect(hits).toEqual([]);
        allowPrivateNetwork = true;
        await expect(manager.listTools({ ...definition, type })).rejects.toThrow();
        expect(hits.length).toBeGreaterThan(0);
      } finally {
        await manager.shutdown();
      }
    });
  }
});
