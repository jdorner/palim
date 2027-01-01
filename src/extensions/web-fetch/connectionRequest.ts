/**
 * Host-side requests the agent makes with a connection (`curl --connection`).
 *
 * The agent names a connection and a path; the host resolves the connection as
 * the consumer `agent:sandbox` (vault ACL and audit), joins the path to the base URL,
 * adds the sign-in headers and query parameters, and sends the request through
 * `safeFetch`. Only the response goes back to the sandbox, never the access
 * data. A path that leaves the base URL's origin is refused, and the sign-in
 * headers are dropped on a redirect to another origin.
 *
 * @module
 */

import {
  AGENT_CONNECTION_CONSUMER,
  connectionUrl,
  consumerMatches,
  HTTP_CAPABILITY,
  RequestTimeoutError,
  safeFetch,
} from "@ext/sdk";
import type { ConnectionInfo, ResolvedConnection } from "@ext/types";
import { type Static, Type } from "@sinclair/typebox";

/** Methods `curl --connection` may send. */
export const CONNECTION_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** Body of `POST /ext/web-fetch/connection-request`. */
export const ConnectionRequestSchema = Type.Object(
  {
    connection: Type.String({ minLength: 1, maxLength: 64 }),
    path: Type.String({ maxLength: 8192 }),
    method: Type.Union(CONNECTION_METHODS.map((m) => Type.Literal(m))),
    headers: Type.Record(Type.String(), Type.String()),
    body: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);

/** A validated connection request. */
export type ConnectionRequest = Static<typeof ConnectionRequestSchema>;

/** The response of a connection request, as handed to the sandbox. */
export interface ConnectionResponse {
  /** HTTP status code. */
  status: number;
  /** HTTP status text. */
  statusText: string;
  /** The `Content-Type` header, or `""`. */
  contentType: string;
  /** The response body as text, capped at `maxBytes`. */
  body: string;
  /** True when the body was cut at `maxBytes`. */
  truncated: boolean;
}

/** A connection the agent may use, as `connections list` shows it. */
export interface AgentConnection {
  /** Connection name. */
  name: string;
  /** Connection type. */
  type: string;
  /** The operator's description, or `""`. */
  description: string;
  /** The base URL request paths are relative to, or `""` when the type has no plain one. */
  baseUrl: string;
  /** The status of the last test. */
  status: string;
}

/** What {@link performConnectionRequest} needs from its surroundings. */
export interface ConnectionRequestDeps {
  /** Resolves a connection for a consumer (throws when it is refused). */
  resolve: (name: string, consumer: string) => Promise<ResolvedConnection>;
  /** The internal hosts an administrator allows beyond the connection's own host. */
  allowHosts: readonly string[];
  /** User-Agent sent unless the request sets one. */
  userAgent: string;
  /** Cap on the response body in bytes. */
  maxBytes: number;
  /** Time limit for the exchange in milliseconds. */
  timeoutMs: number;
  /** Redirects to follow. */
  maxRedirects: number;
}

/** Why a connection request was refused before it was sent, with the HTTP status to answer. */
export class ConnectionRequestError extends Error {
  /**
   * @param status - HTTP status for the route's answer
   * @param message - English explanation, shown to the agent
   */
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ConnectionRequestError";
  }
}

/**
 * Whether a connection's consumers let the agent use it.
 *
 * @param connection - The connection
 * @returns True when a consumer pattern matches {@link AGENT_CONNECTION_CONSUMER}
 */
export function agentMayUse(connection: Pick<ConnectionInfo, "consumers">): boolean {
  return connection.consumers.some((pattern) => consumerMatches(AGENT_CONNECTION_CONSUMER, pattern));
}

/**
 * The HTTP connections the agent may use, without access data.
 *
 * @param connections - All connections
 * @returns Those with the capability `http` whose consumers allow the agent, by name
 */
export function agentConnections(connections: readonly ConnectionInfo[]): AgentConnection[] {
  return connections
    .filter((c) => c.capabilities.includes(HTTP_CAPABILITY) && agentMayUse(c))
    .map((c) => ({
      name: c.name,
      type: c.type,
      description: c.description ?? "",
      baseUrl: typeof c.config.baseUrl === "string" ? c.config.baseUrl : "",
      status: c.status,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Sends a request with a connection's access data, as the agent.
 *
 * The connection's sign-in headers replace same-named headers of the request,
 * and its query parameters are added. The base URL's host may be internal when
 * the connection allows the internal network; every other internal target, e.g.
 * after a redirect, needs the `allowHosts` setting.
 *
 * @param request - The validated request
 * @param deps - Connection resolver, allowlist and limits
 * @returns The response (any status)
 * @throws {ConnectionRequestError} 4xx when the connection is refused, unknown, has no HTTP access, or the path leaves its base URL; 502/504 when the target cannot be reached
 */
export async function performConnectionRequest(
  request: ConnectionRequest,
  deps: ConnectionRequestDeps,
): Promise<ConnectionResponse> {
  let connection: ResolvedConnection;
  try {
    connection = await deps.resolve(request.connection, AGENT_CONNECTION_CONSUMER);
  } catch (err) {
    const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 400;
    throw new ConnectionRequestError(status, err instanceof Error ? err.message : String(err));
  }
  if (!connection.http) {
    throw new ConnectionRequestError(400, `Connection "${request.connection}" cannot sign in HTTP requests`);
  }

  let target: URL;
  try {
    target = connectionUrl(connection.http.baseUrl, request.path, connection.http.query);
  } catch (err) {
    throw new ConnectionRequestError(400, err instanceof Error ? err.message : String(err));
  }

  const headers: Record<string, string> = { "User-Agent": deps.userAgent };
  for (const [name, value] of Object.entries(request.headers)) {
    if (name.toLowerCase() === "user-agent") delete headers["User-Agent"];
    headers[name] = value;
  }
  const credentialHeaders: string[] = [];
  for (const [name, value] of Object.entries(connection.http.headers)) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
    }
    headers[name] = value;
    credentialHeaders.push(name);
  }

  try {
    const res = await safeFetch(target, {
      method: request.method,
      headers,
      body: request.body,
      allowHosts: [...deps.allowHosts, ...(connection.http.allowPrivateNetwork ? [target.hostname] : [])],
      credentialHeaders,
      allowSelfSigned: connection.http.allowSelfSigned,
      maxBytes: deps.maxBytes,
      timeoutMs: deps.timeoutMs,
      maxRedirects: deps.maxRedirects,
    });
    return {
      status: res.status,
      statusText: res.statusText,
      contentType: res.headers.get("content-type") ?? "",
      body: res.text(),
      truncated: res.truncated,
    };
  } catch (err) {
    if (err instanceof RequestTimeoutError) {
      throw new ConnectionRequestError(504, `Request timed out after ${deps.timeoutMs} ms`);
    }
    throw new ConnectionRequestError(502, err instanceof Error ? err.message : String(err));
  }
}
