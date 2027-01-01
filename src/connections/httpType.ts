/**
 * The core `http` connection type: a base URL plus one of the common ways to
 * sign in to an HTTP API (none, bearer token, basic auth, API key in a header
 * or query parameter).
 *
 * @module
 */

import { HTTP_CAPABILITY } from "@shared/connections";
import { Type } from "@sinclair/typebox";
import { safeFetch } from "@src/utils/safeFetch";
import { connectionUrl } from "./httpUrl";
import type { ConnectionHttpAccess, ConnectionTypeDefinition, ResolvedConnection } from "./types";

/** Identifier of the core HTTP connection type. */
export const HTTP_CONNECTION_TYPE = "http";

/** Headers and query parameters that sign in a request. */
export interface HttpAuth {
  /** Headers to add to the request. */
  headers: Record<string, string>;
  /** Query parameters to add to the request URL. */
  query: Record<string, string>;
}

/**
 * Headers and query parameters that sign in a request with an `http` connection.
 *
 * @param connection - The resolved connection (type `http`)
 * @returns The auth headers and query parameters (both empty for mode `none`)
 * @throws If a secret the mode needs is missing
 */
export function httpAuthOf(connection: ResolvedConnection): HttpAuth {
  const auth: HttpAuth = { headers: {}, query: {} };
  const secret = (key: string): string => {
    const value = connection.secrets[key];
    if (!value) throw new Error(`Connection "${connection.name}" has no value for "${key}"`);
    return value;
  };
  switch (connection.authMode) {
    case "bearer":
      auth.headers.Authorization = `Bearer ${secret("token")}`;
      break;
    case "basic": {
      const username = String(connection.config.username ?? "");
      auth.headers.Authorization = `Basic ${Buffer.from(`${username}:${secret("password")}`).toString("base64")}`;
      break;
    }
    case "apiKey": {
      const name = String(connection.config.keyName ?? "");
      if (connection.config.placement === "query") auth.query[name] = secret("key");
      else auth.headers[name] = secret("key");
      break;
    }
    default:
      break;
  }
  return auth;
}

/**
 * The HTTP access of an `http` connection: its base URL and auth.
 *
 * @param connection - The resolved connection (type `http`)
 * @returns Base URL, auth headers and query parameters, and whether untrusted certificates and the internal network are allowed
 * @throws If a secret the sign-in method needs is missing
 */
export function httpAccessOf(connection: ResolvedConnection): ConnectionHttpAccess {
  return {
    baseUrl: String(connection.config.baseUrl ?? ""),
    ...httpAuthOf(connection),
    ...(connection.config.allowSelfSigned === true ? { allowSelfSigned: true } : {}),
    ...(connection.config.allowPrivateNetwork === true ? { allowPrivateNetwork: true } : {}),
  };
}

/**
 * Tests an `http` connection with a GET request to its base URL. A 401 or 403
 * answer counts as failed sign-in; any other answer means the server is
 * reachable and accepts the access data. The base URL's own host may be private
 * only when the connection allows the internal network; every other private
 * target, e.g. after a redirect, stays refused.
 *
 * @param connection - The resolved connection
 * @param options - Abort signal for the time limit
 * @returns The test result
 */
async function testHttpConnection(
  connection: ResolvedConnection,
  options: { signal: AbortSignal },
): Promise<{ ok: boolean; message?: string }> {
  const auth = httpAccessOf(connection);
  const url = connectionUrl(auth.baseUrl, "", auth.query);
  const response = await safeFetch(url, {
    headers: auth.headers,
    allowHosts: auth.allowPrivateNetwork ? [url.hostname] : [],
    credentialHeaders: Object.keys(auth.headers),
    allowSelfSigned: auth.allowSelfSigned,
    maxBytes: 64 * 1024,
    signal: options.signal,
  });
  const message = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`;
  if (response.status === 401 || response.status === 403) {
    return { ok: false, message: `${message}: the server refused the access data` };
  }
  return { ok: true, message };
}

/** The core `http` connection type. */
export const httpConnectionType: ConnectionTypeDefinition = {
  label: "HTTP API",
  description: "A web API reached at a base URL, with a token, user name and password, or API key.",
  icon: "GlobeIcon",
  capabilities: [HTTP_CAPABILITY],
  fields: Type.Object({
    baseUrl: Type.String({
      title: "Base URL",
      description: "Address the request paths are relative to, e.g. https://api.example.com/v1",
      pattern: "^https?://[^\\s/?#]+[^\\s]*$",
    }),
    allowPrivateNetwork: Type.Boolean({
      title: "Allow internal network",
      description:
        "The server may be in your own network (localhost, 192.168.x.x, …). Off: only public addresses are contacted",
      default: false,
    }),
    allowSelfSigned: Type.Boolean({
      title: "Allow self-signed certificates",
      description:
        "Accept any TLS certificate of this server, without verifying it; only for a server in your own network",
      default: false,
    }),
  }),
  addresses: ({ config }) => [String(config.baseUrl ?? "")],
  authModes: {
    none: { label: "No sign-in" },
    bearer: {
      label: "Bearer token",
      fields: Type.Object({
        token: Type.String({ title: "Token", minLength: 1, sensitive: true }),
      }),
    },
    basic: {
      label: "User name and password",
      fields: Type.Object({
        username: Type.String({ title: "User name", minLength: 1 }),
        password: Type.String({ title: "Password", minLength: 1, sensitive: true }),
      }),
    },
    apiKey: {
      label: "API key",
      fields: Type.Object({
        placement: Type.Union([Type.Literal("header"), Type.Literal("query")], {
          title: "Sent as",
          description: "Send the key as a request header or as a query parameter",
          default: "header",
        }),
        keyName: Type.String({
          title: "Header or parameter name",
          description: "e.g. X-API-Key or api_key",
          minLength: 1,
          pattern: "^[A-Za-z0-9!#$%&'*+.^_`|~-]+$",
          default: "X-API-Key",
        }),
        key: Type.String({ title: "API key", minLength: 1, sensitive: true }),
      }),
    },
  },
  test: testHttpConnection,
  httpAccess: httpAccessOf,
};
