/**
 * The `mcp` connection type: a remote MCP server (Streamable HTTP or SSE) that
 * signs in with OAuth 2.1 as the MCP authorization specification describes.
 *
 * The operator enters only the server's URL. When the sign-in starts, the
 * connection finds the rest itself ({@link discoverMcpOAuth}):
 *
 * 1. It sends the server a request without a token; a `401` names the
 *    Protected Resource Metadata (RFC 9728) and the scopes in its
 *    `WWW-Authenticate` header. Without one, the well-known addresses are tried.
 * 2. The Protected Resource Metadata names the authorization server, whose
 *    metadata (RFC 8414 or OpenID Connect discovery) gives the endpoints. The
 *    server must support PKCE with S256.
 * 3. Without a pre-registered client ID, Palim needs a client at the
 *    authorization server. When the server announces
 *    `client_id_metadata_document_supported` and Palim offers its client
 *    metadata document (an `https` `WEB_PUBLIC_URL`), the document's URL is the
 *    client ID (Client ID Metadata Documents). Otherwise Palim registers itself
 *    (Dynamic Client Registration, RFC 7591) and reuses that client for later
 *    sign-ins while the issuer and redirect URI stay the same.
 *
 * The core runs the sign-in and keeps and refreshes the tokens; every
 * authorization and token request carries the server's URL as resource
 * indicator (RFC 8707).
 *
 * @module
 */

import { guardedFetch, safeFetch } from "@ext/sdk";
import type {
  ConnectionOAuthDiscoverContext,
  ConnectionOAuthDiscovery,
  ConnectionOAuthSettings,
  ConnectionTestResult,
  ConnectionTypeDefinition,
  ResolvedConnection,
} from "@ext/types";
import {
  checkResourceAllowed,
  discoverOAuthServerInfo,
  extractWWWAuthenticateParams,
  type FetchLike,
  isHttpsUrl,
  registerClient,
  resourceUrlFromServerUrl,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { Type } from "@sinclair/typebox";
import { createMcpClient } from "./mcpClient";

/** Identifier of the connection type. */
export const MCP_CONNECTION_TYPE = "mcp";

/** Pattern of the server URL field. */
const URL_PATTERN = "^https?://[^\\s/?#]+[^\\s]*$";

/** Largest accepted answer of a metadata or registration endpoint. */
const MAX_RESPONSE_BYTES = 256 * 1024;

/** Time limit of one discovery request. */
const REQUEST_TIMEOUT_MS = 15_000;

/** Name Palim registers itself with at authorization servers. */
const CLIENT_NAME = "Palim";

/**
 * Reads a string setting.
 *
 * @param config - Plain settings
 * @param key - Setting key
 * @returns The trimmed value, or an empty string
 */
function setting(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Splits a scope list (separated by spaces or commas).
 *
 * @param raw - The scope list
 * @returns The scopes, without empties and duplicates
 */
function splitScopes(raw: string | undefined): string[] {
  return [...new Set((raw ?? "").split(/[\s,]+/).filter((scope) => scope !== ""))];
}

/**
 * The hostname of a URL.
 *
 * @param url - The URL
 * @returns The hostname, or nothing when the URL is invalid
 */
function hostOf(url: string): string[] {
  try {
    return [new URL(url).hostname];
  } catch {
    return [];
  }
}

/**
 * The canonical URI of an MCP server, the resource indicator of its tokens:
 * the URL without its fragment.
 *
 * @param url - The server URL as entered
 * @returns The canonical URI, or the input when it is no valid URL
 */
function canonicalResource(url: string): string {
  try {
    return resourceUrlFromServerUrl(url).href;
  } catch {
    return url;
  }
}

/**
 * A fetch for the MCP SDK's discovery functions that goes through `safeFetch`:
 * only the MCP server's own host may be a private address, when the connection
 * allows the internal network; every other address must be public.
 *
 * @param allowHosts - Hosts that may be private addresses
 * @param signal - Aborts every request
 * @returns The fetch function
 */
export function discoveryFetch(allowHosts: readonly string[], signal?: AbortSignal): FetchLike {
  return async (url, init) => {
    const body = init?.body;
    if (body !== undefined && body !== null && typeof body !== "string" && !(body instanceof URLSearchParams)) {
      throw new Error("Unsupported request body");
    }
    const response = await safeFetch(url, {
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      ...(body !== undefined && body !== null ? { body: body.toString() } : {}),
      allowHosts,
      maxBytes: MAX_RESPONSE_BYTES,
      timeoutMs: REQUEST_TIMEOUT_MS,
      ...(signal ? { signal } : {}),
    });
    const empty = response.status === 204 || response.status === 304;
    return new Response(empty ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
}

/**
 * Asks the MCP server without a token what it needs: a `401` answer's
 * `WWW-Authenticate` header may name the resource metadata and the scopes.
 *
 * @param url - The server URL
 * @param fetchFn - The guarded fetch
 * @returns The metadata URL and scopes, when the server named them
 */
async function probeServer(url: string, fetchFn: FetchLike): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
  try {
    const response = await fetchFn(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    if (response.status !== 401 && response.status !== 403) return {};
    const { resourceMetadataUrl, scope } = extractWWWAuthenticateParams(response);
    return { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), ...(scope ? { scope } : {}) };
  } catch {
    // The well-known addresses are tried next.
    return {};
  }
}

/** What a client registration was made for, to decide whether it can be reused. */
interface RegistrationNote {
  /** Issuer of the authorization server. */
  issuer: string;
  /** Redirect URI the client was registered with. */
  redirectUri: string;
  /** Epoch seconds when the client secret expires; 0 when it does not. */
  expiresAt: number;
}

/**
 * Reads a stored registration note.
 *
 * @param raw - The note, as stored
 * @returns The note, or undefined when there is none or it is broken
 */
function parseRegistration(raw: string | undefined): RegistrationNote | undefined {
  if (!raw) return undefined;
  try {
    const note = JSON.parse(raw) as Partial<RegistrationNote>;
    return typeof note.issuer === "string" && typeof note.redirectUri === "string"
      ? { issuer: note.issuer, redirectUri: note.redirectUri, expiresAt: Number(note.expiresAt) || 0 }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Picks how the registered client authenticates at the token endpoint. Palim
 * sends a client secret in the form body, so it asks for `none` (a public
 * client with PKCE) or `client_secret_post`.
 *
 * @param supported - The server's `token_endpoint_auth_methods_supported`
 * @returns The method to register
 */
function tokenEndpointAuthMethod(supported: readonly string[] | undefined): string {
  if (!supported || supported.includes("none")) return "none";
  return supported.includes("client_secret_post") ? "client_secret_post" : "none";
}

/**
 * Discovers the authorization server of an MCP server and, without a
 * pre-registered client, uses Palim's client metadata document as client ID or
 * registers Palim as a client; see the module comment.
 *
 * @param settings - The connection's own settings (`resource` is the server URL)
 * @param context - Redirect URI, the previous discovery, abort signal
 * @param fetchFn - Fetch to use (tests); defaults to {@link discoveryFetch}
 * @returns The endpoints, the client, the resource indicator, and the scopes to ask for
 * @throws If the server has no usable authorization server, it lacks PKCE S256, or no client can be had (no metadata document support, no or failing registration)
 */
export async function discoverMcpOAuth(
  settings: ConnectionOAuthSettings,
  context: ConnectionOAuthDiscoverContext,
  fetchFn: FetchLike = discoveryFetch(settings.allowHosts ?? [], context.signal),
): Promise<ConnectionOAuthDiscovery> {
  const serverUrl = settings.resource;
  if (!serverUrl) throw new Error("The connection has no server URL");

  const challenge = await probeServer(serverUrl, fetchFn);
  const info = await discoverOAuthServerInfo(serverUrl, {
    ...(challenge.resourceMetadataUrl ? { resourceMetadataUrl: challenge.resourceMetadataUrl } : {}),
    fetchFn,
  });
  const metadata = info.authorizationServerMetadata;
  if (!metadata) {
    throw new Error(`Found no authorization server metadata for ${info.authorizationServerUrl}`);
  }
  if (!metadata.code_challenge_methods_supported?.includes("S256")) {
    throw new Error(`The authorization server ${metadata.issuer} does not announce PKCE with S256`);
  }

  // The resource the server names must cover the URL the operator entered.
  let resource = serverUrl;
  const announced = info.resourceMetadata?.resource;
  if (announced) {
    if (!checkResourceAllowed({ requestedResource: serverUrl, configuredResource: announced })) {
      throw new Error(`The server's metadata is for ${announced}, not for ${serverUrl}`);
    }
    resource = announced;
  }

  // Scopes: those the connection names; else those the server asks for or offers.
  const extraScopes =
    settings.scopes.length > 0
      ? []
      : splitScopes(challenge.scope ?? info.resourceMetadata?.scopes_supported?.join(" "));

  const discovery: ConnectionOAuthDiscovery = {
    authUrl: metadata.authorization_endpoint,
    tokenUrl: metadata.token_endpoint,
    resource,
    extraScopes,
  };
  if (settings.clientId) return discovery;

  // A server that fetches client metadata documents takes the document's URL as client ID: nothing to register.
  const clientMetadataUrl = context.clientMetadataUrl;
  if (metadata.client_id_metadata_document_supported === true && clientMetadataUrl && isHttpsUrl(clientMetadataUrl)) {
    return { ...discovery, clientId: clientMetadataUrl };
  }

  const previous = parseRegistration(context.previous?.registration);
  const now = Math.floor(Date.now() / 1000);
  if (
    context.previous?.clientId &&
    previous?.issuer === metadata.issuer &&
    previous.redirectUri === context.redirectUri &&
    (previous.expiresAt === 0 || previous.expiresAt > now + 60)
  ) {
    return {
      ...discovery,
      clientId: context.previous.clientId,
      ...(context.previous.clientSecret ? { clientSecret: context.previous.clientSecret } : {}),
      registration: context.previous.registration,
    };
  }

  if (!metadata.registration_endpoint) {
    const hint =
      metadata.client_id_metadata_document_supported === true
        ? "; it supports client metadata documents, which Palim offers only with an https WEB_PUBLIC_URL"
        : "";
    throw new Error(
      `The authorization server ${metadata.issuer} does not support dynamic client registration${hint}; register a client there and enter its client ID`,
    );
  }
  const client = await registerClient(info.authorizationServerUrl, {
    metadata,
    clientMetadata: {
      client_name: CLIENT_NAME,
      redirect_uris: [context.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: tokenEndpointAuthMethod(metadata.token_endpoint_auth_methods_supported),
    },
    ...(extraScopes.length > 0 || settings.scopes.length > 0
      ? { scope: [...settings.scopes, ...extraScopes].join(" ") }
      : {}),
    fetchFn,
  });
  const note: RegistrationNote = {
    issuer: metadata.issuer,
    redirectUri: context.redirectUri,
    expiresAt: client.client_secret_expires_at ?? 0,
  };
  return {
    ...discovery,
    clientId: client.client_id,
    ...(client.client_secret ? { clientSecret: client.client_secret } : {}),
    registration: JSON.stringify(note),
  };
}

/**
 * Tests an MCP connection: connects to the server with the access token over
 * Streamable HTTP and reports the server's name.
 *
 * @param connection - The resolved connection (with its access token)
 * @param options - Abort signal for the time limit
 * @returns The test result
 */
async function testMcpConnection(
  connection: ResolvedConnection,
  options: { signal: AbortSignal },
): Promise<ConnectionTestResult> {
  if (!connection.oauth || !connection.http) return { ok: false, message: "Not signed in" };
  const url = new URL(connection.http.baseUrl);
  const transport = new StreamableHTTPClientTransport(url, {
    fetch: guardedFetch({ allowHosts: connection.http.allowPrivateNetwork ? [url.hostname] : [] }),
    requestInit: { headers: connection.http.headers, signal: options.signal },
  });
  const client = createMcpClient();
  try {
    await client.connect(transport);
    const server = client.getServerVersion();
    const name = server?.title ?? server?.name ?? "the server";
    const account = connection.oauth.account ? ` as ${connection.oauth.account}` : "";
    return { ok: true, message: `Connected to ${name}${account}` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  } finally {
    await client.close().catch(() => {});
  }
}

/** The `mcp` connection type; see the module comment. */
export const mcpConnectionType: ConnectionTypeDefinition = {
  label: "MCP server (OAuth)",
  description:
    "A remote MCP server that signs in with OAuth 2.1. Palim finds the authorization server and identifies itself as a client.",
  icon: "PlugIcon",
  capabilities: ["http"],
  fields: Type.Object({
    url: Type.String({
      title: "Server URL",
      description: "Address of the MCP server (Streamable HTTP or SSE endpoint)",
      pattern: URL_PATTERN,
    }),
    allowPrivateNetwork: Type.Boolean({
      title: "Allow internal network",
      description:
        "The server may be in your own network (localhost, 192.168.x.x, …). Off: only public addresses are contacted",
      default: false,
    }),
    scopes: Type.Optional(
      Type.String({
        title: "Scopes",
        description: "Separated by spaces. Empty: the scopes the server asks for.",
      }),
    ),
    clientId: Type.Optional(
      Type.String({
        title: "Client ID",
        description:
          "Only when the authorization server neither allows dynamic client registration nor accepts Palim's client metadata document: the ID of a client registered there with Palim's redirect address",
      }),
    ),
  }),
  addresses: ({ config }) => [setting(config, "url")],
  authModes: {
    authorizationCode: {
      label: "Sign in in the browser",
      description: "You sign in at the server's authorization server; it sends the browser back to Palim.",
      fields: Type.Object({
        clientSecret: Type.Optional(
          Type.String({
            title: "Client secret",
            description: "Only for a pre-registered client that has one",
            sensitive: true,
          }),
        ),
      }),
      oauth: {
        grant: "authorizationCode",
        settings: ({ config, secrets }) => {
          const url = setting(config, "url");
          return {
            tokenUrl: "",
            clientId: setting(config, "clientId"),
            clientSecret: secrets.clientSecret || undefined,
            scopes: splitScopes(setting(config, "scopes")),
            resource: canonicalResource(url),
            // Only the server itself; its authorization server must be public.
            allowHosts: config.allowPrivateNetwork === true ? hostOf(url) : [],
          };
        },
        discover: (settings, context) => discoverMcpOAuth(settings, context),
      },
    },
  },
  test: testMcpConnection,
  httpAccess: (connection) => {
    if (!connection.oauth) throw new Error(`Connection "${connection.name}" is not signed in`);
    return {
      baseUrl: setting(connection.config, "url"),
      headers: { Authorization: `Bearer ${connection.oauth.accessToken}` },
      query: {},
      ...(connection.config.allowPrivateNetwork === true ? { allowPrivateNetwork: true } : {}),
    };
  },
};
