/**
 * Tests for the TLS handling of the MCP client manager's HTTP transports.
 */

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SELF_SIGNED_TEST_TLS } from "@src/utils/selfSignedTestTls";
import type { Logger } from "logging";
import { createClientManager, unverifiedFetch } from "./clientManager";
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
    const manager = createClientManager(logger, async () => ({ url, headers: {}, allowSelfSigned }));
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

  test("another origin is still verified", async () => {
    await expect(unverifiedFetch("https://mcp.example")(url)).rejects.toThrow("self signed certificate");
    expect((await unverifiedFetch(url.origin)(url)).status).toBe(405);
  });
});
