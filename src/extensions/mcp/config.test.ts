/**
 * Tests for the MCP server config helpers.
 */

import { describe, expect, test } from "bun:test";
import { serversUsingConnection } from "./config";
import type { McpServerDefinition } from "./types";

/** A server definition with the given transport. */
function server(name: string, type: McpServerDefinition["type"], config: object): McpServerDefinition {
  return {
    name,
    type,
    config: config as McpServerDefinition["config"],
    enabled: true,
    toolsHash: null,
    lastSyncedAt: null,
    lastError: null,
  };
}

describe("serversUsingConnection", () => {
  const servers = [
    server("gh", "streamable-http", { connection: "github" }),
    server("events", "sse", { url: "/sse", connection: "github" }),
    server("other", "streamable-http", { connection: "gitlab" }),
    server("plain", "streamable-http", { url: "https://mcp.example.com" }),
    server("local", "stdio", { command: "mcp" }),
  ];

  test("lists the http and sse servers that take their access from the connection", () => {
    expect(serversUsingConnection(servers, "github")).toEqual(["gh", "events"]);
    expect(serversUsingConnection(servers, "none")).toEqual([]);
  });
});
