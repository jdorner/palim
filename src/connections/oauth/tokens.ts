/**
 * OAuth2 tokens of connections: where they are kept, and how a valid access
 * token is found.
 *
 * - The refresh token (and, when the provider issues none, the access token
 *   itself) lives in the vault next to the connection's other secrets, under
 *   the reserved keys {@link OAUTH_SECRET_KEYS}. Reading it goes through the
 *   vault's ACL and audit log with the resolving consumer.
 * - Access tokens are cached in memory until shortly before they expire.
 * - Refreshes are serialized per connection: concurrent users share one token
 *   request. That matters for providers that rotate the refresh token on every
 *   use (Microsoft): two parallel refreshes would invalidate each other.
 * - A rotated refresh token is stored before the access token is handed out.
 * - A sign-in or a change of the connection bumps its generation, so a refresh
 *   that was in flight cannot overwrite the new tokens.
 *
 * @module
 */

import type { OAuthGrant } from "@shared/connections";
import type { SecretVault } from "@src/secrets/vault";
import type { ConnectionOAuthAccess, ConnectionOAuthDiscovery, ConnectionOAuthSettings } from "../types";
import {
  accountFromIdToken,
  clientCredentialsToken,
  OAuthError,
  type OAuthHttp,
  refreshAccessToken,
  type TokenSet,
} from "./protocol";

/** Vault keys of the tokens, next to the connection's own secret fields. */
export const OAUTH_SECRET_KEYS = {
  refreshToken: "oauth.refreshToken",
  accessToken: "oauth.accessToken",
  /** Client secret of a client registered at sign-in (see {@link ConnectionOAuthDiscovery}). */
  clientSecret: "oauth.clientSecret",
} as const;

/** The settings a sign-in discovered, as stored with the sign-in state (the client secret is in the vault). */
export type StoredOAuthDiscovery = Omit<ConnectionOAuthDiscovery, "clientSecret">;

/** Prefix of the vault keys reserved for tokens; field keys may not start with it. */
export const OAUTH_KEY_PREFIX = "oauth.";

/** Hand out a cached access token only while it is valid this much longer. */
const EXPIRY_MARGIN_MS = 60_000;

/** Lifetime assumed for a renewable access token when the provider does not say. */
const DEFAULT_LIFETIME_S = 3600;

/**
 * The non-secret part of a connection's sign-in, stored with the connection
 * (`auth_state` column).
 */
export interface OAuthState {
  /** Fingerprint of the settings the tokens were issued for (see {@link oauthSettingsKey}). */
  settingsKey: string;
  /** The signed-in account, when known. */
  account?: string;
  /** Scopes granted at the sign-in or the last refresh. */
  grantedScopes: string[];
  /** Epoch ms of the sign-in. */
  signedInAt: number;
  /** Epoch ms when the stored access token expires (only when there is no refresh token), or null when it does not. */
  accessTokenExpiresAt?: number | null;
  /** Settings the sign-in discovered (endpoints, registered client), laid over the connection's settings. */
  discovered?: StoredOAuthDiscovery;
}

/**
 * The provider refused the stored grant, or there is none: the connection
 * needs a new sign-in.
 */
export class OAuthSignInRequiredError extends Error {
  /**
   * @param message - English explanation
   */
  constructor(message: string) {
    super(message);
    this.name = "OAuthSignInRequiredError";
  }
}

/**
 * Fingerprint of the settings tokens are bound to: the grant, the client, and
 * the endpoints. Tokens issued under other settings are dropped.
 *
 * @param grant - The sign-in method's grant
 * @param settings - The OAuth2 settings
 * @returns The fingerprint
 */
export function oauthSettingsKey(grant: OAuthGrant, settings: ConnectionOAuthSettings): string {
  return JSON.stringify([
    grant,
    settings.clientId,
    settings.tokenUrl,
    settings.authUrl ?? "",
    settings.deviceCodeUrl ?? "",
    // Only when set, so the fingerprints of connections without one stay as they were.
    ...(settings.resource ? [settings.resource] : []),
  ]);
}

/**
 * Lays the settings a sign-in discovered over a connection's own settings.
 * Discovered values that are absent or empty leave the own ones.
 *
 * @param settings - The connection's own settings
 * @param discovered - The discovered settings, or undefined
 * @param clientSecret - The discovered client secret from the vault, when there is one
 * @returns The settings to use
 */
export function withDiscovery(
  settings: ConnectionOAuthSettings,
  discovered: StoredOAuthDiscovery | undefined,
  clientSecret?: string,
): ConnectionOAuthSettings {
  if (!discovered) return settings;
  const merged: ConnectionOAuthSettings = { ...settings };
  if (discovered.authUrl) merged.authUrl = discovered.authUrl;
  if (discovered.tokenUrl) merged.tokenUrl = discovered.tokenUrl;
  if (discovered.clientId) {
    // A registered client comes with its own secret (or none: a public client).
    merged.clientId = discovered.clientId;
    merged.clientSecret = clientSecret;
  }
  if (discovered.resource) merged.resource = discovered.resource;
  if (discovered.extraScopes) merged.extraScopes = [...(settings.extraScopes ?? []), ...discovered.extraScopes];
  if (discovered.allowHosts) merged.allowHosts = [...(settings.allowHosts ?? []), ...discovered.allowHosts];
  return merged;
}

/**
 * The scopes a connection needs but was not granted.
 *
 * @param settings - The OAuth2 settings (needed scopes, normalization)
 * @param granted - The granted scopes
 * @returns The missing scopes, in the settings' order
 */
export function missingScopes(settings: ConnectionOAuthSettings, granted: readonly string[]): string[] {
  const normalize = settings.normalizeScope ?? ((scope: string) => scope);
  const have = new Set(granted.map(normalize));
  return settings.scopes.filter((scope) => !have.has(normalize(scope)));
}

/**
 * Every scope a sign-in asks for: the needed ones plus the extra ones.
 *
 * @param settings - The OAuth2 settings
 * @param granted - Scopes granted before, kept when extending the permission
 * @returns The scopes, without duplicates
 */
export function requestedScopes(settings: ConnectionOAuthSettings, granted: readonly string[] = []): string[] {
  return [...new Set([...settings.scopes, ...(settings.extraScopes ?? []), ...granted])];
}

/** A connection whose access token is wanted. */
export interface TokenRequest {
  /** Connection name. */
  name: string;
  /** Vault scope of the connection's secrets. */
  scope: string;
  /** The sign-in method's grant. */
  grant: OAuthGrant;
  /** The connection's OAuth2 settings, with the client secret (and the discovered settings laid over them). */
  settings: ConnectionOAuthSettings;
  /** Fingerprint of the connection's own settings (see {@link oauthSettingsKey}). */
  settingsKey: string;
  /** Consumer the token is resolved for (vault ACL and audit). */
  consumer: string;
  /** ACL of the connection's secrets, for storing a rotated refresh token. */
  acl: string[];
}

/** Dependencies of {@link OAuthTokens}. */
export interface OAuthTokenDeps {
  /** Returns the secret vault, or undefined when it is off. */
  vault: () => SecretVault | undefined;
  /** HTTP client for the token endpoint. */
  http: OAuthHttp;
  /** Reads a connection's sign-in state. */
  readState: (name: string) => OAuthState | null;
  /**
   * Stores a connection's sign-in state after a refresh.
   *
   * @param name - Connection name
   * @param state - The new state
   */
  writeState: (name: string, state: OAuthState) => void;
  /**
   * Marks a connection as needing a new sign-in.
   *
   * @param name - Connection name
   * @param message - Why
   */
  markSignInRequired: (name: string, message: string) => void;
  /** Clock (injectable for tests). */
  now?: () => number;
}

/** A cached access token. */
interface CachedToken {
  /** The access token. */
  accessToken: string;
  /** Epoch ms of expiry, or null when it does not expire. */
  expiresAt: number | null;
}

/** Finds valid access tokens and stores new ones; see the module comment. */
export class OAuthTokens {
  private readonly deps: OAuthTokenDeps;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedToken>();
  private readonly inflight = new Map<string, Promise<CachedToken>>();
  private readonly generations = new Map<string, number>();

  /**
   * @param deps - Vault, HTTP client, state access, clock
   */
  constructor(deps: OAuthTokenDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Returns a valid access token for a connection, from the cache or by
   * refreshing it (one refresh at a time per connection).
   *
   * @param request - The connection, its settings, and the consumer
   * @returns The access token, the granted scopes, and the account
   * @throws {OAuthSignInRequiredError} When there is no usable grant
   * @throws {OAuthError} When the token endpoint fails otherwise (e.g. unreachable)
   */
  async access(request: TokenRequest): Promise<ConnectionOAuthAccess> {
    const state = this.deps.readState(request.name);
    const token = await this.validToken(request, state);
    const current = this.deps.readState(request.name) ?? state;
    return {
      accessToken: token.accessToken,
      scopes: current?.grantedScopes ?? requestedScopes(request.settings),
      ...(current?.account ? { account: current.account } : {}),
    };
  }

  /**
   * Stores the tokens of a new sign-in and returns its state. Old tokens are
   * replaced; a refresh still in flight is ignored.
   *
   * @param request - The connection (consumer is the core)
   * @param tokens - The tokens from the provider
   * @param discovered - Settings the sign-in discovered, kept for later use of the tokens
   * @returns The new sign-in state
   * @throws If the vault is off
   */
  async store(
    request: Omit<TokenRequest, "consumer">,
    tokens: TokenSet,
    discovered?: ConnectionOAuthDiscovery,
  ): Promise<OAuthState> {
    const vault = this.deps.vault();
    if (!vault) throw new Error("Secret vault not available");
    this.forget(request.name);
    const now = this.now();
    const renewable = request.grant === "clientCredentials" || tokens.refreshToken !== undefined;
    const expiresAt = tokens.expiresIn || renewable ? this.expiry(tokens) : null;
    if (request.grant !== "clientCredentials") {
      const write: Record<string, string> = tokens.refreshToken
        ? { [OAUTH_SECRET_KEYS.refreshToken]: tokens.refreshToken }
        : { [OAUTH_SECRET_KEYS.accessToken]: tokens.accessToken };
      await vault.bulkUpsert(request.scope, write, request.acl, { skipOwnerPattern: true });
      const stale = tokens.refreshToken ? OAUTH_SECRET_KEYS.accessToken : OAUTH_SECRET_KEYS.refreshToken;
      if (vault.listKeys(request.scope).includes(stale)) vault.remove(request.scope, stale, "core:connections");
    }
    const { clientSecret, ...storedDiscovery } = discovered ?? {};
    if (clientSecret) {
      await vault.bulkUpsert(request.scope, { [OAUTH_SECRET_KEYS.clientSecret]: clientSecret }, request.acl, {
        skipOwnerPattern: true,
      });
    } else if (vault.listKeys(request.scope).includes(OAUTH_SECRET_KEYS.clientSecret)) {
      vault.remove(request.scope, OAUTH_SECRET_KEYS.clientSecret, "core:connections");
    }
    this.cache.set(request.name, { accessToken: tokens.accessToken, expiresAt });
    let account = accountFromIdToken(tokens.idToken);
    if (!account && request.settings.account) {
      account = await request.settings.account(tokens.accessToken).catch(() => undefined);
    }
    return {
      settingsKey: request.settingsKey,
      ...(account ? { account } : {}),
      grantedScopes: tokens.scopes ?? requestedScopes(request.settings),
      signedInAt: now,
      accessTokenExpiresAt: tokens.refreshToken ? null : expiresAt,
      ...(discovered ? { discovered: storedDiscovery } : {}),
    };
  }

  /**
   * Drops a connection's cached token and makes a refresh in flight stale.
   * The stored tokens are removed by the caller (with the connection's secrets).
   *
   * @param name - Connection name
   */
  forget(name: string): void {
    this.cache.delete(name);
    this.inflight.delete(name);
    this.generations.set(name, (this.generations.get(name) ?? 0) + 1);
  }

  /**
   * Returns the cached token while it is valid, or waits for the one refresh
   * of the connection.
   *
   * @param request - The connection
   * @param state - Its sign-in state
   * @returns A valid token
   */
  private async validToken(request: TokenRequest, state: OAuthState | null): Promise<CachedToken> {
    const cached = this.cache.get(request.name);
    if (cached && (cached.expiresAt === null || cached.expiresAt - EXPIRY_MARGIN_MS > this.now())) return cached;
    const pending = this.inflight.get(request.name);
    if (pending) return pending;
    const generation = this.generations.get(request.name) ?? 0;
    const refresh = this.fetchToken(request, state, generation).finally(() => {
      if (this.inflight.get(request.name) === refresh) this.inflight.delete(request.name);
    });
    this.inflight.set(request.name, refresh);
    return refresh;
  }

  /**
   * Gets a new access token: with the client credentials, the refresh token,
   * or the stored access token (providers without refresh tokens).
   *
   * @param request - The connection
   * @param state - Its sign-in state
   * @param generation - The connection's generation when the refresh started
   * @returns The new token
   */
  private async fetchToken(request: TokenRequest, state: OAuthState | null, generation: number): Promise<CachedToken> {
    const { settings } = request;
    const client = { clientId: settings.clientId, clientSecret: settings.clientSecret };
    const allowHosts = settings.allowHosts ?? [];

    if (request.grant === "clientCredentials") {
      if (!settings.clientSecret)
        throw new OAuthSignInRequiredError(`Connection "${request.name}" has no client secret`);
      const tokens = await this.requestOrMark(request.name, () =>
        clientCredentialsToken(
          this.deps.http,
          settings.tokenUrl,
          client,
          requestedScopes(settings),
          allowHosts,
          settings.resource,
        ),
      );
      return this.keep(request.name, generation, tokens);
    }

    if (!state || state.settingsKey !== request.settingsKey) {
      throw new OAuthSignInRequiredError(
        `Connection "${request.name}" is not signed in; sign in on the Connections page`,
      );
    }
    const refreshToken = await this.readSecret(request, OAUTH_SECRET_KEYS.refreshToken);
    if (!refreshToken) {
      // Providers without refresh tokens (e.g. GitHub OAuth apps): the access token is the grant.
      const accessToken = await this.readSecret(request, OAUTH_SECRET_KEYS.accessToken);
      const expiresAt = state.accessTokenExpiresAt ?? null;
      if (accessToken && (expiresAt === null || expiresAt - EXPIRY_MARGIN_MS > this.now())) {
        const token = { accessToken, expiresAt };
        if ((this.generations.get(request.name) ?? 0) === generation) this.cache.set(request.name, token);
        return token;
      }
      const message = accessToken ? "The access token has expired" : "No stored sign-in";
      this.deps.markSignInRequired(request.name, message);
      throw new OAuthSignInRequiredError(
        `Connection "${request.name}": ${message}; sign in again on the Connections page`,
      );
    }

    const tokens = await this.requestOrMark(request.name, () =>
      refreshAccessToken(this.deps.http, settings.tokenUrl, client, refreshToken, allowHosts, settings.resource),
    );
    if ((this.generations.get(request.name) ?? 0) !== generation) {
      // Signed in again (or changed) meanwhile: the result belongs to the old grant.
      return { accessToken: tokens.accessToken, expiresAt: this.expiry(tokens) };
    }
    const vault = this.deps.vault();
    if (tokens.refreshToken && tokens.refreshToken !== refreshToken && vault) {
      await vault.bulkUpsert(request.scope, { [OAUTH_SECRET_KEYS.refreshToken]: tokens.refreshToken }, request.acl, {
        skipOwnerPattern: true,
      });
    }
    if (tokens.scopes && state.grantedScopes.join(" ") !== tokens.scopes.join(" ")) {
      this.deps.writeState(request.name, { ...state, grantedScopes: tokens.scopes });
    }
    return this.keep(request.name, generation, tokens);
  }

  /**
   * Runs a token request; a refused grant or client marks the connection as
   * needing a new sign-in.
   *
   * @param name - Connection name
   * @param request - The token request
   * @returns The tokens
   * @throws {OAuthSignInRequiredError} When the provider refused the grant or the client
   * @throws {OAuthError} On other failures
   */
  private async requestOrMark(name: string, request: () => Promise<TokenSet>): Promise<TokenSet> {
    try {
      return await request();
    } catch (err) {
      if (err instanceof OAuthError && (err.code === "invalid_grant" || err.code === "invalid_client")) {
        this.deps.markSignInRequired(name, err.message);
        throw new OAuthSignInRequiredError(
          `The sign-in of connection "${name}" has expired or was revoked; sign in again on the Connections page (${err.message})`,
        );
      }
      throw err;
    }
  }

  /**
   * Caches a new token, unless the connection changed meanwhile.
   *
   * @param name - Connection name
   * @param generation - The generation the request started with
   * @param tokens - The new tokens
   * @returns The token
   */
  private keep(name: string, generation: number, tokens: TokenSet): CachedToken {
    const token = { accessToken: tokens.accessToken, expiresAt: this.expiry(tokens) };
    if ((this.generations.get(name) ?? 0) === generation) this.cache.set(name, token);
    return token;
  }

  /**
   * When a new, renewable access token expires.
   *
   * @param tokens - The tokens
   * @returns Epoch ms (an hour when the provider gave no lifetime)
   */
  private expiry(tokens: TokenSet): number {
    return this.now() + (tokens.expiresIn ?? DEFAULT_LIFETIME_S) * 1000;
  }

  /**
   * Reads a stored token through the vault's ACL and audit log.
   *
   * @param request - The connection and consumer
   * @param key - The token's vault key
   * @returns The token, or null when none is stored
   * @throws If the vault is off or refuses the consumer
   */
  private async readSecret(request: TokenRequest, key: string): Promise<string | null> {
    const vault = this.deps.vault();
    if (!vault) throw new Error("Secret vault not available");
    const resolution = await vault.resolve(request.scope, key, request.consumer);
    if (!resolution.granted) {
      throw new Error(`"${request.consumer}" may not use connection "${request.name}" (${resolution.reason})`);
    }
    return resolution.value;
  }
}
