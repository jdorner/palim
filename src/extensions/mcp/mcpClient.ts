/**
 * The MCP client Palim connects to servers with.
 *
 * @module
 */

import { Client } from "@modelcontextprotocol/client";

/**
 * Timeout for the `server/discover` probe (ms). On stdio a silent probe means
 * a server from before protocol 2026-07-28, and the client falls back to the
 * `initialize` handshake, so the probe must end well inside the connect timeout.
 */
const PROBE_TIMEOUT_MS = 2_000;

/**
 * Creates an MCP client that probes for protocol 2026-07-28 and falls back
 * to the `initialize` handshake of older servers.
 *
 * @returns A new, unconnected client
 */
export function createMcpClient(): Client {
  return new Client(
    { name: "pi-agent-mcp", version: "1.0.0" },
    { versionNegotiation: { mode: "auto", probe: { timeoutMs: PROBE_TIMEOUT_MS } } },
  );
}
