/**
 * Address and sign-in of Streamable HTTP and SSE servers: from their own
 * `url` and `headers`, or from a connection on the Connections page.
 *
 * A server with a `connection` uses the connection's HTTP access (base URL,
 * sign-in headers and query parameters), resolved as the consumer
 * {@link MCP_CONSUMER} before every use, so OAuth2 access tokens are always
 * current. Its own `url` is then a path relative to the connection's address
 * (empty: the address itself), and its own headers are sent too; the
 * connection's headers win.
 *
 * @module
 */

import { connectionUrl } from "@ext/sdk";
import type { ConnectionInfo, ExtensionContext } from "@ext/types";
import type { HttpAccessResolver, HttpServerAccess } from "./clientManager";
import type { McpServerDefinition, SseConfig, StreamableHttpConfig } from "./types";

/** Consumer identity the extension resolves connections as. */
export const MCP_CONSUMER = "ext:mcp";

/** The capability a connection needs to serve as an MCP server's access. */
const HTTP_CAPABILITY = "http";

/**
 * Whether a connection's consumers allow the MCP extension.
 *
 * @param connection - The connection
 * @returns True when a consumer pattern matches {@link MCP_CONSUMER}
 */
function allowsMcp(connection: ConnectionInfo): boolean {
  return connection.consumers.some((pattern) => pattern === "*" || pattern === "ext:*" || pattern === MCP_CONSUMER);
}

/**
 * Why a connection cannot serve as an MCP server's access.
 *
 * @param ctx - Extension context (connections)
 * @param name - Connection name
 * @returns The reason, or null when the connection fits
 */
export function connectionProblem(ctx: Pick<ExtensionContext, "connections">, name: string): string | null {
  const connection = ctx.connections.get(name);
  if (!connection) return `Connection "${name}" does not exist`;
  if (!connection.typeAvailable) return `The type of connection "${name}" is not available`;
  if (!connection.capabilities.includes(HTTP_CAPABILITY)) {
    return `Connection "${name}" has no capability "${HTTP_CAPABILITY}"`;
  }
  if (!allowsMcp(connection)) {
    return `Connection "${name}" does not allow "${MCP_CONSUMER}"; add it to the connection's consumers`;
  }
  return null;
}

/**
 * The endpoint of a server that uses a connection. Without a path it is the
 * connection's address exactly as entered (`connectionUrl` would add a
 * trailing slash, which an MCP endpoint such as `/mcp` may not answer).
 *
 * @param baseUrl - The connection's address
 * @param path - The server's own url: empty, or a path relative to the address
 * @param query - Sign-in query parameters of the connection
 * @returns The endpoint
 * @throws If the address is invalid or the path leads to another origin
 */
function serverUrl(baseUrl: string, path: string, query: Record<string, string>): URL {
  if (path.trim() !== "") return connectionUrl(baseUrl, path, query);
  const url = new URL(baseUrl);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url;
}

/**
 * Creates the resolver of HTTP and SSE server access for the client manager.
 *
 * @param ctx - Extension context (connections)
 * @returns The resolver
 */
export function createHttpAccessResolver(ctx: Pick<ExtensionContext, "connections">): HttpAccessResolver {
  return async (server: McpServerDefinition): Promise<HttpServerAccess> => {
    const config = server.config as StreamableHttpConfig | SseConfig;
    const own = config.headers ?? {};
    if (!config.connection) {
      if (!config.url) throw new Error(`MCP server "${server.name}" has no url`);
      return {
        url: new URL(config.url),
        headers: { ...own },
        ...(config.allowPrivateNetwork === true ? { allowPrivateNetwork: true } : {}),
      };
    }
    const resolved = await ctx.connections.resolve(config.connection, { consumer: MCP_CONSUMER });
    if (!resolved.http) throw new Error(`Connection "${config.connection}" gives no HTTP access`);
    const { baseUrl, headers, query, allowSelfSigned, allowPrivateNetwork } = resolved.http;
    // The connection's headers win, whatever the case of the server's own.
    const taken = new Set(Object.keys(headers).map((key) => key.toLowerCase()));
    const kept = Object.fromEntries(Object.entries(own).filter(([key]) => !taken.has(key.toLowerCase())));
    return {
      url: serverUrl(baseUrl, config.url ?? "", query),
      headers: { ...kept, ...headers },
      ...(allowSelfSigned ? { allowSelfSigned } : {}),
      ...(allowPrivateNetwork ? { allowPrivateNetwork } : {}),
    };
  };
}
