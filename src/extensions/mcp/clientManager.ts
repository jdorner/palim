/**
 * MCP Client Manager - maintains a pool of MCP client connections.
 *
 * - stdio transports: kept alive for the runtime, reconnect on failure
 * - streamable-http / sse: kept while their address and headers stay the same.
 *   Those are worked out before every use ({@link HttpAccessResolver}), so a
 *   server that uses a connection reconnects with the new access token after
 *   a refresh.
 *
 * Provides `listTools()` and `callTool()` methods that auto-connect
 * to the target server if not already connected.
 */

import type { Client, FetchLike } from "@modelcontextprotocol/client";
import { SSEClientTransport, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { Logger } from "logging";
import { createMcpClient } from "./mcpClient";
import type { McpCallToolResult, McpServerDefinition, McpToolDefinition, StdioConfig } from "./types";

/** Connection timeout for boot-time introspection (ms). */
const CONNECT_TIMEOUT_MS = 5_000;

/** Address and headers of a Streamable HTTP or SSE server. */
export interface HttpServerAccess {
  /** The server's endpoint. */
  url: URL;
  /** Headers sent with every request (e.g. `Authorization`). */
  headers: Record<string, string>;
  /** Whether untrusted TLS certificates of the server's origin are accepted. */
  allowSelfSigned?: boolean;
}

/**
 * The fetch for a server whose TLS certificate is not verified. Only requests
 * to the server's own origin skip the check; the SDK follows redirects itself
 * and calls this once per hop.
 *
 * @param origin - The server's origin
 * @returns The fetch function
 */
export function unverifiedFetch(origin: string): FetchLike {
  return (url, init) =>
    fetch(url, {
      ...init,
      ...(new URL(url).origin === origin ? { tls: { rejectUnauthorized: false } } : {}),
    } as RequestInit);
}

/**
 * Works out the address and headers of a Streamable HTTP or SSE server, from
 * its own config or from the connection it uses.
 *
 * @param server - The server
 * @returns Address and headers
 * @throws If the server's connection cannot be used
 */
export type HttpAccessResolver = (server: McpServerDefinition) => Promise<HttpServerAccess>;

/** Tracks the state of a single MCP server connection. */
interface ConnectionEntry {
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;
  connected: boolean;
  /** Address and headers the connection was made with (HTTP transports); a change reconnects. */
  accessKey?: string;
}

/** Public interface for the MCP client manager. */
export interface McpClientManager {
  /** Connect to a server and list its tools. Auto-connects if needed. */
  listTools(server: McpServerDefinition): Promise<McpToolDefinition[]>;

  /** Call a tool on an MCP server. Auto-connects if needed. */
  callTool(server: McpServerDefinition, toolName: string, args: Record<string, unknown>): Promise<McpCallToolResult>;

  /** Disconnect a specific server (for cleanup or reconnect). */
  disconnect(serverName: string): Promise<void>;

  /** Shutdown all connections and release resources. */
  shutdown(): Promise<void>;
}

/**
 * Creates a new {@link McpClientManager} instance.
 *
 * @param logger - Logger for connection events
 * @param resolveHttpAccess - Works out address and headers of HTTP and SSE servers before each use
 * @returns A client manager ready to manage MCP connections
 */
export function createClientManager(logger: Logger, resolveHttpAccess: HttpAccessResolver): McpClientManager {
  const connections = new Map<string, ConnectionEntry>();

  /**
   * Ensures a connection exists for the given server. Reuses an existing
   * connection while it is alive and, for HTTP transports, its address and
   * headers are unchanged. Creates a new one otherwise.
   */
  async function ensureConnected(server: McpServerDefinition): Promise<Client> {
    if (server.type !== "stdio" && server.type !== "streamable-http" && server.type !== "sse") {
      throw new Error(`Transport type "${server.type}" is not supported`);
    }
    const access = server.type === "stdio" ? undefined : await resolveHttpAccess(server);
    const accessKey = access && JSON.stringify([access.url.href, access.headers, access.allowSelfSigned === true]);

    const existing = connections.get(server.name);
    if (existing?.connected && existing.accessKey === accessKey) {
      return existing.client;
    }

    // Clean up any stale entry
    if (existing) {
      await safeClose(existing, server.name);
      connections.delete(server.name);
    }

    if (!access) return connectStdio(server);
    return connectHttp(server, access, accessKey!);
  }

  /**
   * Connects to a stdio MCP server by spawning the child process.
   */
  async function connectStdio(server: McpServerDefinition): Promise<Client> {
    const config = server.config as StdioConfig;

    const transport = new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: config.env,
      cwd: config.cwd ?? undefined,
      stderr: "pipe",
    });

    const client = createMcpClient();

    // Set up connection timeout
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`Connection timeout (${CONNECT_TIMEOUT_MS}ms)`)), CONNECT_TIMEOUT_MS);
    });

    try {
      await Promise.race([client.connect(transport), timeoutPromise]);
    } catch (err) {
      // Clean up on failure
      try {
        await transport.close();
      } catch {
        // Ignore close errors
      }
      throw err;
    }

    const entry: ConnectionEntry = { client, transport, connected: true };

    // Track disconnection
    transport.onclose = () => {
      entry.connected = false;
      logger.warn(`MCP server "${server.name}" disconnected`);
    };

    transport.onerror = (error) => {
      logger.error(`MCP server "${server.name}" transport error:`, error.message);
      entry.connected = false;
    };

    connections.set(server.name, entry);
    logger.debug(`Connected to MCP server "${server.name}" (stdio, pid: ${transport.pid})`);

    return client;
  }

  /**
   * Connects to a Streamable HTTP or SSE MCP server.
   */
  async function connectHttp(
    server: McpServerDefinition,
    access: HttpServerAccess,
    accessKey: string,
  ): Promise<Client> {
    const requestInit = Object.keys(access.headers).length > 0 ? { headers: access.headers } : undefined;
    const options = {
      requestInit,
      ...(access.allowSelfSigned ? { fetch: unverifiedFetch(access.url.origin) } : {}),
    };
    // SSEClientTransport is deprecated with the SSE transport itself, but servers that only
    // speak SSE remain; the SDK asks clients to support both during the migration.
    const transport =
      server.type === "sse"
        ? new SSEClientTransport(access.url, options)
        : new StreamableHTTPClientTransport(access.url, options);

    const client = createMcpClient();

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`Connection timeout (${CONNECT_TIMEOUT_MS}ms)`)), CONNECT_TIMEOUT_MS);
    });

    try {
      await Promise.race([client.connect(transport), timeoutPromise]);
    } catch (err) {
      try {
        await transport.close();
      } catch {
        // Ignore close errors
      }
      throw err;
    }

    const entry: ConnectionEntry = { client, transport, connected: true, accessKey };
    connections.set(server.name, entry);
    logger.debug(`Connected to MCP server "${server.name}" (${server.type})`);

    return client;
  }

  /**
   * Safely closes a connection entry, suppressing errors.
   */
  async function safeClose(entry: ConnectionEntry, name: string): Promise<void> {
    try {
      await entry.client.close();
    } catch (err) {
      logger.debug(`Error closing client for "${name}": ${err}`);
    }
    try {
      await entry.transport.close();
    } catch (err) {
      logger.debug(`Error closing transport for "${name}": ${err}`);
    }
    entry.connected = false;
  }

  return {
    async listTools(server: McpServerDefinition): Promise<McpToolDefinition[]> {
      const client = await ensureConnected(server);
      const result = await client.listTools();

      return result.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown>,
      }));
    },

    async callTool(
      server: McpServerDefinition,
      toolName: string,
      args: Record<string, unknown>,
    ): Promise<McpCallToolResult> {
      let client: Client;

      try {
        client = await ensureConnected(server);
      } catch (err) {
        // If reconnection fails, propagate the error
        throw new Error(
          `Failed to connect to MCP server "${server.name}": ${err instanceof Error ? err.message : err}`,
        );
      }

      try {
        const result = await client.callTool({ name: toolName, arguments: args });
        return {
          content: (result.content ?? []) as McpCallToolResult["content"],
          isError: result.isError === true,
        };
      } catch (err) {
        // On call failure, try reconnecting once (handles stale connections)
        const entry = connections.get(server.name);
        if (entry) {
          logger.warn(`Tool call failed on "${server.name}", attempting reconnect...`);
          await safeClose(entry, server.name);
          connections.delete(server.name);

          // Retry once with a fresh connection
          client = await ensureConnected(server);
          const result = await client.callTool({ name: toolName, arguments: args });
          return {
            content: (result.content ?? []) as McpCallToolResult["content"],
            isError: result.isError === true,
          };
        }
        throw err;
      }
    },

    async disconnect(serverName: string): Promise<void> {
      const entry = connections.get(serverName);
      if (entry) {
        await safeClose(entry, serverName);
        connections.delete(serverName);
        logger.debug(`Disconnected from MCP server "${serverName}"`);
      }
    },

    async shutdown(): Promise<void> {
      const names = [...connections.keys()];
      for (const name of names) {
        const entry = connections.get(name);
        if (entry) {
          await safeClose(entry, name);
        }
      }
      connections.clear();
      if (names.length > 0) {
        logger.info(`Closed ${names.length} MCP connection(s)`);
      }
    },
  };
}
