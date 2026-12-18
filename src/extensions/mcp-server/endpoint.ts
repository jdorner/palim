/**
 * The MCP endpoint: bearer-token and Origin checks, then one stateless MCP
 * server per request with plain JSON replies. It serves protocol revision
 * 2026-07-28 and, for older clients, stateless 2025 Streamable HTTP (no
 * sessions).
 *
 * @module
 */

import { createHash, timingSafeEqual } from "node:crypto";
import {
  createMcpHandler,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
} from "@modelcontextprotocol/server";
import { callTool, TOOL_DEFINITIONS, type ToolDeps } from "./tools";

/** Server name and version announced to clients (`server/discover`, or the `initialize` reply of older clients). */
export interface ServerInfo {
  name: string;
  version: string;
}

/** What one request needs, resolved fresh per request. */
export interface EndpointState {
  /** The configured MCP token, or null when unset. */
  token: string | null;
  /** Origins a browser may call from (the server's own); requests without Origin always pass. */
  allowedOrigins: string[];
  /** Builds the tool dependencies, or returns why the endpoint is unavailable. */
  toolDeps: () => ToolDeps | { unavailable: string };
}

/**
 * Compares two secrets in constant time (hashing first so lengths match).
 *
 * @param a - Presented value
 * @param b - Expected value
 * @returns True when equal
 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** A JSON-RPC style error reply (the shape MCP clients expect from HTTP errors). */
function errorResponse(status: number, message: string, headers: Record<string, string> = {}): Response {
  return Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status, headers: { ...headers } },
  );
}

/**
 * Builds an MCP server offering the workflow tools.
 *
 * @param deps - Client, allow check, and limits
 * @param info - Server name and version
 * @returns The server, not yet connected
 */
function createServer(deps: ToolDeps, info: ServerInfo): McpServer {
  const server = new McpServer(info, { capabilities: { tools: {} } });
  for (const tool of TOOL_DEFINITIONS) {
    server.registerTool(tool.name, { description: tool.description, inputSchema: tool.inputSchema }, (args) =>
      callTool(deps, tool.name, args as Record<string, unknown>),
    );
  }
  return server;
}

/**
 * Handles one HTTP request to the MCP endpoint.
 *
 * @param request - The incoming request (body unread)
 * @param state - Token, origins, and tool dependencies
 * @param info - Server name and version
 * @returns The HTTP response
 */
export async function handleMcpRequest(request: Request, state: EndpointState, info: ServerInfo): Promise<Response> {
  if (request.method !== "POST") {
    // Stateless server: no SSE stream (GET) and no sessions to end (DELETE).
    return errorResponse(405, "Method not allowed", { Allow: "POST" });
  }

  const origin = request.headers.get("origin");
  if (origin && !state.allowedOrigins.includes(origin)) {
    return errorResponse(403, "Origin not allowed");
  }

  if (!state.token) return errorResponse(503, "MCP server is not configured (MCP_TOKEN secret missing)");
  const auth = request.headers.get("authorization") ?? "";
  const presented = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!presented || !safeEqual(presented, state.token)) {
    return errorResponse(401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
  }

  const deps = state.toolDeps();
  if ("unavailable" in deps) return errorResponse(503, deps.unavailable);

  // Requests without the 2026-07-28 `_meta` envelope come from older clients.
  // They get the 2025 stateless transport with JSON replies (the SDK's own
  // fallback would answer with SSE streams).
  if (await isLegacyRequest(request)) {
    const server = createServer(deps, info);
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      await server.close();
    }
  }

  // The handler is built per request because the tool dependencies are. With
  // no notifications sent before a result, its replies are plain JSON.
  const handler = createMcpHandler(() => createServer(deps, info), { legacy: "reject" });
  return handler.fetch(request);
}
