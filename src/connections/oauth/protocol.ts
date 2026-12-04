/**
 * OAuth2 protocol helpers: PKCE, consent URLs, and the token requests of the
 * authorization-code, refresh-token, device-authorization, and
 * client-credentials grants.
 *
 * Stateless; the HTTP client is a parameter, so the sign-in flows, the token
 * refresh, and the tests (with a fake client) share the same code.
 *
 * @module
 */

import { safeFetch } from "@src/utils/safeFetch";

/** Time limit of one request to an OAuth2 endpoint. */
const REQUEST_TIMEOUT_MS = 20_000;

/** Largest accepted endpoint answer. */
const MAX_RESPONSE_BYTES = 256 * 1024;

/** One POST of a form to an OAuth2 endpoint. */
export interface OAuthRequest {
  /** Endpoint URL. */
  url: string;
  /** Form-encoded body. */
  body: string;
  /** Hosts that may be private addresses (endpoints an operator entered). */
  allowHosts: readonly string[];
}

/** The answer of an OAuth2 endpoint. */
export interface OAuthResponse {
  /** HTTP status. */
  status: number;
  /** Body text. */
  text: string;
}

/** Sends a request to an OAuth2 endpoint (injectable for tests). */
export type OAuthHttp = (request: OAuthRequest) => Promise<OAuthResponse>;

/**
 * The default HTTP client: `safeFetch` without redirects, so a token request
 * never reaches an internal address unless the operator entered that endpoint.
 *
 * @param request - The request
 * @returns Status and body text
 */
export const defaultOAuthHttp: OAuthHttp = async (request) => {
  const response = await safeFetch(request.url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: request.body,
    allowHosts: request.allowHosts,
    maxRedirects: 0,
    maxBytes: MAX_RESPONSE_BYTES,
    timeoutMs: REQUEST_TIMEOUT_MS,
  });
  return { status: response.status, text: response.text() };
};

/** The client of an OAuth2 app registration. */
export interface OAuthClient {
  /** Client ID. */
  clientId: string;
  /** Client secret; absent for public clients. */
  clientSecret?: string;
}

/** A token endpoint answer, normalized. */
export interface TokenSet {
  /** The access token. */
  accessToken: string;
  /** Refresh token; on a refresh only when the provider rotates it. */
  refreshToken?: string;
  /** OpenID Connect ID token, when OpenID scopes were requested. */
  idToken?: string;
  /** Access-token lifetime in seconds, when the provider says. */
  expiresIn?: number;
  /** Granted scopes, when the provider lists them (RFC 6749: absent means as requested). */
  scopes?: string[];
}

/**
 * Error answered by an OAuth2 endpoint. `code` is the RFC 6749 `error` value
 * (e.g. `invalid_grant`, `authorization_pending`) when the answer had one.
 */
export class OAuthError extends Error {
  /** The OAuth2 `error` code, when the endpoint sent one. */
  readonly code: string | undefined;

  /**
   * @param message - English explanation
   * @param code - OAuth2 `error` code of the answer
   */
  constructor(message: string, code?: string) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
  }
}

/**
 * Splits a scope list as providers write it: separated by spaces, or by
 * commas (GitHub).
 *
 * @param raw - The scope list, or undefined
 * @returns The scopes, without empties and duplicates
 */
export function splitScopes(raw: string | undefined): string[] {
  return [...new Set((raw ?? "").split(/[\s,]+/).filter((scope) => scope !== ""))];
}

/**
 * POSTs a form to an OAuth2 endpoint and parses the JSON answer.
 *
 * @param http - HTTP client
 * @param url - Endpoint URL
 * @param params - Form fields; undefined and empty values are left out
 * @param allowHosts - Hosts that may be private addresses
 * @returns The parsed JSON object
 * @throws {OAuthError} On a network failure, a non-2xx status, or an answer that is not a JSON object
 */
async function postForm(
  http: OAuthHttp,
  url: string,
  params: Record<string, string | undefined>,
  allowHosts: readonly string[],
): Promise<Record<string, unknown>> {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") form.set(key, value);
  }
  let response: OAuthResponse;
  try {
    response = await http({ url, body: form.toString(), allowHosts });
  } catch (err) {
    throw new OAuthError(`Request to ${url} failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const text = response.text.trim();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  const body = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : undefined;
  // GitHub answers errors with status 200 and an `error` field.
  const code = typeof body?.error === "string" ? body.error : undefined;
  if (response.status < 200 || response.status >= 300 || code) {
    const description = typeof body?.error_description === "string" ? body.error_description : text;
    throw new OAuthError(
      `${url} answered ${response.status}${code ? ` ${code}` : ""}: ${description || "no details"}`,
      code,
    );
  }
  if (!body) throw new OAuthError(`${url} did not answer with JSON`);
  return body;
}

/**
 * Turns a token endpoint answer into a {@link TokenSet}.
 *
 * @param body - The parsed answer
 * @returns The token set
 * @throws {OAuthError} When the answer has no access token
 */
function toTokenSet(body: Record<string, unknown>): TokenSet {
  const accessToken = body.access_token;
  if (typeof accessToken !== "string" || accessToken === "") {
    throw new OAuthError("The token answer contained no access_token");
  }
  const expiresIn = typeof body.expires_in === "string" ? Number(body.expires_in) : body.expires_in;
  return {
    accessToken,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : undefined,
    idToken: typeof body.id_token === "string" ? body.id_token : undefined,
    expiresIn: typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : undefined,
    scopes: typeof body.scope === "string" ? splitScopes(body.scope) : undefined,
  };
}

/**
 * Creates a PKCE verifier and its S256 challenge (RFC 7636).
 *
 * @returns The verifier (kept on the server) and the challenge (sent in the consent URL)
 */
export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: Buffer.from(new Uint8Array(digest)).toString("base64url") };
}

/** Input of {@link buildAuthUrl}. */
export interface AuthUrlInput {
  /** Authorization (consent) endpoint. */
  authUrl: string;
  /** Client ID. */
  clientId: string;
  /** Callback URL registered with the provider. */
  redirectUri: string;
  /** Scopes to ask for. */
  scopes: readonly string[];
  /** One-time anti-CSRF nonce. */
  state: string;
  /** PKCE S256 challenge. */
  challenge: string;
  /** Resource indicator (RFC 8707), when the tokens are for one API. */
  resource?: string;
  /** Extra query parameters (e.g. Google's `access_type=offline`). */
  params?: Record<string, string>;
}

/**
 * Builds the consent URL of an authorization-code grant with PKCE. Query
 * parameters already in the endpoint URL are kept.
 *
 * @param input - Endpoint, client, redirect, scopes, state, challenge
 * @returns The URL to open in the browser
 */
export function buildAuthUrl(input: AuthUrlInput): string {
  const url = new URL(input.authUrl);
  const params: Record<string, string> = {
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: "code",
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
    ...input.params,
  };
  if (input.scopes.length > 0) params.scope = input.scopes.join(" ");
  if (input.resource) params.resource = input.resource;
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.href;
}

/**
 * Exchanges an authorization code for tokens.
 *
 * @param http - HTTP client
 * @param tokenUrl - Token endpoint
 * @param client - The app's client
 * @param code - Code from the callback
 * @param redirectUri - Redirect URI of the consent request
 * @param verifier - PKCE verifier of the consent request
 * @param allowHosts - Hosts that may be private addresses
 * @param resource - Resource indicator (RFC 8707) to send, when the tokens are for one API
 * @returns The tokens
 * @throws {OAuthError} When the exchange fails
 */
export async function exchangeCode(
  http: OAuthHttp,
  tokenUrl: string,
  client: OAuthClient,
  code: string,
  redirectUri: string,
  verifier: string,
  allowHosts: readonly string[] = [],
  resource?: string,
): Promise<TokenSet> {
  return toTokenSet(
    await postForm(
      http,
      tokenUrl,
      {
        grant_type: "authorization_code",
        client_id: client.clientId,
        client_secret: client.clientSecret,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
      },
      allowHosts,
    ),
  );
}

/**
 * Exchanges a refresh token for a new access token. Providers that rotate
 * refresh tokens (Microsoft) return a new one, which the caller must store.
 *
 * @param http - HTTP client
 * @param tokenUrl - Token endpoint
 * @param client - The app's client
 * @param refreshToken - The stored refresh token
 * @param allowHosts - Hosts that may be private addresses
 * @param resource - Resource indicator (RFC 8707) to send, when the tokens are for one API
 * @returns The tokens
 * @throws {OAuthError} When the exchange fails (`invalid_grant`: revoked or expired)
 */
export async function refreshAccessToken(
  http: OAuthHttp,
  tokenUrl: string,
  client: OAuthClient,
  refreshToken: string,
  allowHosts: readonly string[] = [],
  resource?: string,
): Promise<TokenSet> {
  return toTokenSet(
    await postForm(
      http,
      tokenUrl,
      {
        grant_type: "refresh_token",
        client_id: client.clientId,
        client_secret: client.clientSecret,
        refresh_token: refreshToken,
        resource,
      },
      allowHosts,
    ),
  );
}

/**
 * Gets an access token with the client-credentials grant (the app signs in as
 * itself, without a user).
 *
 * @param http - HTTP client
 * @param tokenUrl - Token endpoint
 * @param client - The app's client (with secret)
 * @param scopes - Scopes to ask for
 * @param allowHosts - Hosts that may be private addresses
 * @param resource - Resource indicator (RFC 8707) to send, when the tokens are for one API
 * @returns The tokens
 * @throws {OAuthError} When the request fails
 */
export async function clientCredentialsToken(
  http: OAuthHttp,
  tokenUrl: string,
  client: OAuthClient,
  scopes: readonly string[],
  allowHosts: readonly string[] = [],
  resource?: string,
): Promise<TokenSet> {
  return toTokenSet(
    await postForm(
      http,
      tokenUrl,
      {
        grant_type: "client_credentials",
        client_id: client.clientId,
        client_secret: client.clientSecret,
        scope: scopes.join(" "),
        resource,
      },
      allowHosts,
    ),
  );
}

/** Answer of a device-authorization endpoint (RFC 8628). */
export interface DeviceCodeGrant {
  /** Code to poll the token endpoint with. */
  deviceCode: string;
  /** Short code the user enters. */
  userCode: string;
  /** Page where the user enters the code. */
  verificationUri: string;
  /** Seconds until the codes expire. */
  expiresIn: number;
  /** Least polling interval in seconds. */
  interval: number;
}

/**
 * Starts a device-authorization grant.
 *
 * @param http - HTTP client
 * @param deviceCodeUrl - Device-authorization endpoint
 * @param client - The app's client
 * @param scopes - Scopes to ask for
 * @param allowHosts - Hosts that may be private addresses
 * @param resource - Resource indicator (RFC 8707) to send, when the tokens are for one API
 * @returns The codes to show and to poll with
 * @throws {OAuthError} When the request fails
 */
export async function startDeviceCode(
  http: OAuthHttp,
  deviceCodeUrl: string,
  client: OAuthClient,
  scopes: readonly string[],
  allowHosts: readonly string[] = [],
  resource?: string,
): Promise<DeviceCodeGrant> {
  const body = await postForm(
    http,
    deviceCodeUrl,
    { client_id: client.clientId, client_secret: client.clientSecret, scope: scopes.join(" "), resource },
    allowHosts,
  );
  const deviceCode = body.device_code;
  const userCode = body.user_code;
  const verificationUri = body.verification_uri ?? body.verification_url;
  if (typeof deviceCode !== "string" || typeof userCode !== "string" || typeof verificationUri !== "string") {
    throw new OAuthError("The device answer lacks device_code, user_code, or verification_uri");
  }
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
  return {
    deviceCode,
    userCode,
    verificationUri,
    expiresIn: number(body.expires_in, 900),
    interval: number(body.interval, 5),
  };
}

/** Result of one device-code poll. */
export type DevicePollResult = { status: "complete"; tokens: TokenSet } | { status: "pending"; slowDown: boolean };

/**
 * Polls the token endpoint once for a device-authorization grant.
 *
 * @param http - HTTP client
 * @param tokenUrl - Token endpoint
 * @param client - The app's client
 * @param deviceCode - Device code from {@link startDeviceCode}
 * @param allowHosts - Hosts that may be private addresses
 * @param resource - Resource indicator (RFC 8707) to send, when the tokens are for one API
 * @returns `complete` with the tokens, or `pending` while the user has not finished
 * @throws {OAuthError} When the user declined or the code expired
 */
export async function pollDeviceCode(
  http: OAuthHttp,
  tokenUrl: string,
  client: OAuthClient,
  deviceCode: string,
  allowHosts: readonly string[] = [],
  resource?: string,
): Promise<DevicePollResult> {
  try {
    const tokens = toTokenSet(
      await postForm(
        http,
        tokenUrl,
        {
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          client_id: client.clientId,
          client_secret: client.clientSecret,
          device_code: deviceCode,
          resource,
        },
        allowHosts,
      ),
    );
    return { status: "complete", tokens };
  } catch (err) {
    if (err instanceof OAuthError && err.code === "authorization_pending")
      return { status: "pending", slowDown: false };
    if (err instanceof OAuthError && err.code === "slow_down") return { status: "pending", slowDown: true };
    throw err;
  }
}

/**
 * Reads the account's address from an OpenID Connect ID token. The token comes
 * straight from the token endpoint over TLS, so its signature is not checked
 * (OIDC Core 3.1.3.7 allows this).
 *
 * @param idToken - Compact JWT, or undefined
 * @returns The `email` (or Microsoft's `preferred_username`) claim, or undefined
 */
export function accountFromIdToken(idToken: string | undefined): string | undefined {
  const payload = idToken?.split(".")[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    const account = claims.email ?? claims.preferred_username;
    return typeof account === "string" && account !== "" ? account : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads `code`, `state` and `error` from the address the provider redirected
 * the browser to (for pasting it when the redirect cannot reach Palim).
 *
 * @param input - The full redirected URL, or just its query string
 * @returns The parameters found
 */
export function parseRedirectedUrl(input: string): { code?: string; state?: string; error?: string } {
  const trimmed = input.trim();
  const query = trimmed.includes("?") ? trimmed.slice(trimmed.indexOf("?") + 1) : trimmed;
  const params = new URLSearchParams(query.split("#")[0]);
  return {
    code: params.get("code") ?? undefined,
    state: params.get("state") ?? undefined,
    error: params.get("error") ?? undefined,
  };
}
