/**
 * Connection service: stores connections, keeps their secrets in the secret
 * vault, hands out their access data to allowed consumers, and tests them.
 *
 * The plain settings live in the `connections` table. The secret settings live
 * in the vault under the scope `connection:<name>`, one row per field, with the
 * connection's consumers as ACL. `{{secret.KEY}}` cannot reach those rows (see
 * {@link SecretVault.resolveByKey}); only {@link ConnectionService.resolve} does.
 *
 * A sign-in method can be an OAuth2 sign-in (`authModes.<id>.oauth`). Its
 * tokens are stored in the same vault scope under reserved keys, its sign-in
 * state (account, granted scopes) in the `auth_state` column; see
 * `oauth/tokens.ts` for the refresh and `oauth/signIn.ts` for the sign-in.
 *
 * @module
 */

import {
  CONNECTION_NAME_PATTERN,
  type ConnectionInfo,
  type ConnectionOAuthInfo,
  type ConnectionStatus,
  type ConnectionTestResult,
  hasFieldGroup,
  MAIL_CAPABILITIES,
  type OAuthGrant,
  requiredFieldKeys,
  sensitiveFieldKeys,
} from "@shared/connections";
import { isValidConsumerPattern, matchesPattern, missingConsumerPatterns } from "@shared/consumers";
import { type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { SecretVault } from "@src/secrets/vault";
import { findPrivateTarget, type HostResolver, privateTargetMessage } from "@src/utils/safeFetch";
import { formatValidationErrors } from "@src/utils/validation";
import { and, eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import { defaultOAuthHttp, OAuthError, type OAuthHttp, type TokenSet } from "./oauth/protocol";
import {
  missingScopes,
  OAUTH_KEY_PREFIX,
  OAUTH_SECRET_KEYS,
  OAuthSignInRequiredError,
  type OAuthState,
  OAuthTokens,
  oauthSettingsKey,
  withDiscovery,
} from "./oauth/tokens";
import { connections } from "./schema";
import { type ConnectionTypeRegistry, connectionCapabilities, type RegisteredConnectionType } from "./typeRegistry";
import type {
  ConnectionOAuthDiscoverContext,
  ConnectionOAuthDiscovery,
  ConnectionOAuthMode,
  ConnectionOAuthSettings,
  ResolvedConnection,
} from "./types";

const logger = createLogger("Connections");

/**
 * Consumer identity of the core itself (e.g. the connection test). It is
 * always part of a connection's ACL.
 */
export const CONNECTION_CORE_CONSUMER = "core:connections";

/** Time limit of a connection test. */
const TEST_TIMEOUT_MS = 20_000;

/** Longest accepted description. */
const MAX_DESCRIPTION_LENGTH = 1024;

/** Why a connection operation failed, with the HTTP status to answer with. */
export class ConnectionError extends Error {
  /**
   * @param status - HTTP status for the API (400, 403, 404, 409, 502 for a failing provider, 503)
   * @param message - English explanation
   * @param signInRequired - True when the connection needs a new OAuth2 sign-in
   */
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 502 | 503,
    message: string,
    readonly signInRequired = false,
  ) {
    super(message);
    this.name = "ConnectionError";
  }
}

/** What an OAuth2 sign-in of a connection needs. */
export interface OAuthSignInTarget {
  /** Connection name. */
  name: string;
  /** Vault scope of the connection's secrets. */
  scope: string;
  /** ACL of the connection's secrets. */
  acl: string[];
  /** The sign-in method's grant. */
  grant: OAuthGrant;
  /** The OAuth2 settings, with the client secret and the settings the last sign-in discovered. */
  settings: ConnectionOAuthSettings;
  /** The connection's own OAuth2 settings, without discovered ones. */
  ownSettings: ConnectionOAuthSettings;
  /** Fingerprint of the own settings, to notice changes during the sign-in. */
  settingsKey: string;
  /** Scopes granted at the last sign-in (kept when extending the permission). */
  grantedScopes: string[];
  /** What the last sign-in discovered (with its client secret), while the settings are the same. */
  discovered?: ConnectionOAuthDiscovery;
  /** Discovers the rest of the settings; set when the sign-in method has a `discover` step. */
  discover?: (context: ConnectionOAuthDiscoverContext) => Promise<ConnectionOAuthDiscovery>;
}

/** The OAuth2 settings of a resolved connection. */
interface EffectiveOAuthSettings {
  /** The connection's own settings. */
  own: ConnectionOAuthSettings;
  /** Fingerprint of the own settings. */
  settingsKey: string;
  /** The own settings with the discovered ones laid over them. */
  settings: ConnectionOAuthSettings;
  /** The discovery of the current sign-in, with its client secret. */
  discovered?: ConnectionOAuthDiscovery;
}

/** Options of {@link ConnectionService}. */
export interface ConnectionServiceOptions {
  /** HTTP client for OAuth2 token endpoints (injectable for tests). */
  oauthHttp?: OAuthHttp;
  /** Clock (injectable for tests). */
  now?: () => number;
  /** Hostname resolver for the internal network check (injectable for tests). */
  resolveHost?: HostResolver;
}

/** The settings of a connection, as written by the API. */
export interface ConnectionWrite {
  /** Connection type identifier (cannot change after creation). */
  type: string;
  /** Selected sign-in method of the type. */
  authMode: string;
  /** Optional description; null or empty clears it. */
  description?: string | null;
  /** Plain (non-secret) settings. */
  config: Record<string, unknown>;
  /**
   * Secret settings to store. A key that is absent keeps its stored value;
   * `null` clears an optional one.
   */
  secrets?: Record<string, string | null>;
  /** Consumer patterns allowed to use the connection's access data. */
  consumers: string[];
}

/** A row of the `connections` table. */
type ConnectionRow = typeof connections.$inferSelect;

/** The fields of a connection type in one sign-in method, split by kind. */
interface FieldLayout {
  /** Schema properties by key (shared fields and the mode's fields). */
  properties: Record<string, TSchema>;
  /** Keys of the plain fields. */
  plainKeys: string[];
  /** Keys of the secret fields. */
  secretKeys: string[];
  /** Keys of the required fields. */
  requiredKeys: Set<string>;
}

/**
 * The fields a connection of a type has in a given sign-in method.
 *
 * @param registered - The connection type
 * @param authMode - The sign-in method
 * @returns The field layout
 */
function fieldLayout(registered: RegisteredConnectionType, authMode: string): FieldLayout {
  const { fields } = registered.definition;
  const modeFields = registered.definition.authModes[authMode]?.fields;
  const properties = {
    ...((fields?.properties ?? {}) as Record<string, TSchema>),
    ...((modeFields?.properties ?? {}) as Record<string, TSchema>),
  };
  const secretKeys = [
    ...sensitiveFieldKeys(fields as Record<string, unknown> | undefined),
    ...sensitiveFieldKeys(modeFields as Record<string, unknown> | undefined),
  ];
  const requiredKeys = new Set([
    ...requiredFieldKeys(fields as Record<string, unknown> | undefined),
    ...requiredFieldKeys(modeFields as Record<string, unknown> | undefined),
  ]);
  const plainKeys = Object.keys(properties).filter((key) => !secretKeys.includes(key));
  return { properties, plainKeys, secretKeys, requiredKeys };
}

/**
 * Vault scope of a connection's secrets.
 *
 * @param name - Connection name
 * @returns The scope
 */
function scopeOf(name: string): string {
  return `${SecretVault.CONNECTION_SCOPE_PREFIX}${name}`;
}

/**
 * The OAuth2 part of a sign-in method.
 *
 * @param registered - The connection type, or undefined when it is not available
 * @param authMode - The sign-in method
 * @returns The OAuth2 definition, or undefined when the method is no OAuth2 sign-in
 */
function oauthModeOf(
  registered: RegisteredConnectionType | undefined,
  authMode: string,
): ConnectionOAuthMode | undefined {
  return registered?.definition.authModes[authMode]?.oauth;
}

/**
 * Whether a vault key holds an OAuth2 token rather than a field value.
 *
 * @param key - Vault key of a connection secret
 * @returns True for a token key
 */
function isTokenKey(key: string): boolean {
  return key.startsWith(OAUTH_KEY_PREFIX);
}

/**
 * Parses a JSON column, falling back when the value is broken.
 *
 * @param raw - The stored JSON
 * @param fallback - Value for unparsable input
 * @returns The parsed value
 */
function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Stores connections and resolves their access data. See the module comment
 * for where each part is kept.
 */
export class ConnectionService {
  private readonly db: BunSQLiteDatabase<any>;
  private readonly getVault: () => SecretVault | undefined;
  /** The connection types (core and extensions). */
  readonly types: ConnectionTypeRegistry;
  /** Called after a connection was created, changed, or deleted. */
  private readonly changeListeners: Array<() => void> = [];
  /** OAuth2 tokens: cache, refresh, storage. */
  private readonly tokens: OAuthTokens;
  private readonly now: () => number;
  private readonly resolveHost: HostResolver | undefined;

  /**
   * @param db - The shared Drizzle database
   * @param getVault - Returns the secret vault, or undefined when it is disabled
   * @param types - The connection type lookup
   * @param options - OAuth2 HTTP client and clock (for tests)
   */
  constructor(
    db: BunSQLiteDatabase<any>,
    getVault: () => SecretVault | undefined,
    types: ConnectionTypeRegistry,
    options: ConnectionServiceOptions = {},
  ) {
    this.db = db;
    this.getVault = getVault;
    this.types = types;
    this.now = options.now ?? Date.now;
    this.resolveHost = options.resolveHost;
    this.tokens = new OAuthTokens({
      vault: getVault,
      http: options.oauthHttp ?? defaultOAuthHttp,
      now: this.now,
      readState: (name) => this.authStateOf(this.row(name)),
      writeState: (name, state) => this.setAuthState(name, state),
      markSignInRequired: (name, message) => {
        this.setStatus(name, "needs_reauth", message);
        this.notifyChange();
      },
    });
  }

  /**
   * Registers a listener called after a connection was created, changed, or
   * deleted (e.g. to refresh the connection dropdowns of open editors).
   *
   * @param listener - Called without arguments; a throw is logged and ignored
   */
  onChange(listener: () => void): void {
    this.changeListeners.push(listener);
  }

  /** Calls the change listeners. */
  private notifyChange(): void {
    for (const listener of this.changeListeners) {
      try {
        listener();
      } catch (err) {
        logger.warn(`Connection change listener failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * Whether the secret vault is available (needed for connections with secrets).
   *
   * @returns True when the vault is on
   */
  vaultAvailable(): boolean {
    return this.getVault() !== undefined;
  }

  /**
   * Lists all connections, sorted by name, without secret values.
   *
   * @returns The connections
   */
  list(): ConnectionInfo[] {
    return this.db
      .select()
      .from(connections)
      .orderBy(connections.name)
      .all()
      .map((row) => this.toInfo(row));
  }

  /**
   * Looks up one connection, without secret values.
   *
   * @param name - Connection name
   * @returns The connection, or null when there is none
   */
  get(name: string): ConnectionInfo | null {
    const row = this.row(name);
    return row ? this.toInfo(row) : null;
  }

  /**
   * Creates a connection.
   *
   * @param name - Unique connection name
   * @param input - Type, sign-in method, settings, secrets and consumers
   * @param actor - Consumer identity of the writer, for the vault audit log
   * @returns The new connection
   * @throws {ConnectionError} 400 on invalid input, 409 when the name is taken, 503 when secrets are needed but the vault is off
   */
  async create(name: string, input: ConnectionWrite, actor: string): Promise<ConnectionInfo> {
    if (!new RegExp(CONNECTION_NAME_PATTERN).test(name)) {
      throw new ConnectionError(
        400,
        `Invalid connection name "${name}" (lowercase letters, digits, and dashes, starting with a letter, at most 64 characters)`,
      );
    }
    if (this.row(name)) throw new ConnectionError(409, `Connection already exists: ${name}`);

    const registered = this.requireType(input.type);
    const plan = this.planWrite(registered, input, []);
    await this.refusePrivateAddress(registered, input.authMode, plan.config);
    await this.writeSecrets(name, plan.write, plan.remove, input.consumers, actor);

    const now = this.now();
    const oauth = oauthModeOf(registered, input.authMode);
    this.db
      .insert(connections)
      .values({
        name,
        type: input.type,
        authMode: input.authMode,
        description: plan.description,
        config: JSON.stringify(plan.config),
        consumers: JSON.stringify(plan.consumers),
        status: oauth && oauth.grant !== "clientCredentials" ? "needs_reauth" : "untested",
        createdAt: now,
        updatedAt: now,
      })
      .run();
    logger.info(`Connection "${name}" (${input.type}/${input.authMode}) created`);
    this.notifyChange();
    return this.get(name)!;
  }

  /**
   * Changes a connection. Its type cannot change. Secret fields absent from
   * the input keep their stored values. A change to the sign-in method, the
   * settings or the secrets resets the status to `untested`. OAuth2 tokens are
   * kept unless the sign-in method, the client or an endpoint changed; then
   * the status becomes `needs_reauth`. Scopes that are needed but not granted
   * make it `missing_scopes`.
   *
   * @param name - Connection name
   * @param input - The new settings
   * @param actor - Consumer identity of the writer, for the vault audit log
   * @returns The changed connection
   * @throws {ConnectionError} 404 when there is no such connection, 400 on invalid input, 503 when secrets are needed but the vault is off
   */
  async update(name: string, input: ConnectionWrite, actor: string): Promise<ConnectionInfo> {
    const row = this.row(name);
    if (!row) throw new ConnectionError(404, `Connection not found: ${name}`);
    if (input.type !== row.type) throw new ConnectionError(400, "The type of a connection cannot be changed");

    const registered = this.requireType(input.type);
    const storedKeys = this.getVault()?.listKeys(scopeOf(name)) ?? [];
    const plan = this.planWrite(
      registered,
      input,
      storedKeys.filter((key) => !isTokenKey(key)),
    );
    await this.refusePrivateAddress(registered, input.authMode, plan.config);

    // OAuth2 tokens stay valid only for the same grant, client and endpoints.
    const oauth = oauthModeOf(registered, input.authMode);
    const settings = oauth?.settings({ config: plan.config, secrets: {} });
    let authState = this.authStateOf(row);
    const tokensValid =
      authState !== null &&
      oauth !== undefined &&
      settings !== undefined &&
      input.authMode === row.authMode &&
      oauthSettingsKey(oauth.grant, settings) === authState.settingsKey;
    const dropTokens = storedKeys.filter(isTokenKey);
    if (tokensValid) dropTokens.length = 0;
    else authState = null;
    await this.writeSecrets(name, plan.write, [...plan.remove, ...dropTokens], input.consumers, actor);

    const configJson = JSON.stringify(plan.config);
    const changed =
      input.authMode !== row.authMode ||
      configJson !== row.config ||
      Object.keys(plan.write).length > 0 ||
      plan.remove.length > 0;
    if (changed || dropTokens.length > 0) this.tokens.forget(name);
    let status: ConnectionStatus = "untested";
    if (oauth && settings && oauth.grant !== "clientCredentials") {
      if (!authState) status = "needs_reauth";
      else if (missingScopes(settings, authState.grantedScopes).length > 0) status = "missing_scopes";
    }
    this.db
      .update(connections)
      .set({
        authMode: input.authMode,
        description: plan.description,
        config: configJson,
        consumers: JSON.stringify(plan.consumers),
        authState: authState ? JSON.stringify(authState) : null,
        ...(changed ? { status, lastError: null, lastTestedAt: null } : {}),
        updatedAt: this.now(),
      })
      .where(eq(connections.name, name))
      .run();
    logger.info(`Connection "${name}" updated`);
    this.notifyChange();
    return this.get(name)!;
  }

  /**
   * Adds consumer patterns to a connection, keeping everything else: its
   * settings, secrets, sign-in and status. Patterns it already grants are
   * skipped, so a repeated call changes nothing.
   *
   * @param name - Connection name
   * @param patterns - The consumer patterns to allow
   * @param actor - Consumer identity of the writer, for the vault audit log
   * @returns The connection with its new consumers
   * @throws {ConnectionError} 404 when there is no such connection, 400 on an invalid pattern
   */
  allowConsumers(name: string, patterns: readonly string[], actor: string): ConnectionInfo {
    const row = this.row(name);
    if (!row) throw new ConnectionError(404, `Connection not found: ${name}`);
    for (const pattern of patterns) {
      if (!isValidConsumerPattern(pattern)) throw new ConnectionError(400, `Invalid consumer pattern: ${pattern}`);
    }
    const existing = parseJson<string[]>(row.consumers, []);
    const added = missingConsumerPatterns(existing, patterns);
    if (added.length === 0) return this.toInfo(row);
    const consumers = [...existing, ...added];
    this.getVault()?.updateScopeAcl(scopeOf(name), [CONNECTION_CORE_CONSUMER, ...consumers], actor);
    this.db
      .update(connections)
      .set({ consumers: JSON.stringify(consumers), updatedAt: this.now() })
      .where(eq(connections.name, name))
      .run();
    logger.info(`Connection "${name}" now allows ${added.join(", ")}`);
    this.notifyChange();
    return this.get(name)!;
  }

  /**
   * Deletes a connection and its secrets.
   *
   * @param name - Connection name
   * @param actor - Consumer identity of the deleter, for the vault audit log
   * @returns True when it existed
   */
  remove(name: string, actor: string): boolean {
    if (!this.row(name)) return false;
    this.getVault()?.removeScope(scopeOf(name), actor);
    this.db.delete(connections).where(eq(connections.name, name)).run();
    this.tokens.forget(name);
    logger.info(`Connection "${name}" deleted`);
    this.notifyChange();
    return true;
  }

  /**
   * Hands out a connection's access data, with its secrets decrypted, to an
   * allowed consumer. Every secret read is checked and audited by the vault.
   *
   * @param name - Connection name
   * @param consumer - Consumer identity (e.g. `workflow:daily-report`)
   * @returns The resolved connection (with a valid access token for an OAuth2 sign-in, and the HTTP and mail access its type and capabilities give)
   * @throws {ConnectionError} 404 when there is no such connection or its type is not available, 403 when the consumer is not allowed, 409 when an OAuth2 sign-in is needed, 502 when the token endpoint fails, 503 when the vault is needed but off
   */
  async resolve(name: string, consumer: string): Promise<ResolvedConnection> {
    const { row, registered, resolved } = await this.resolveSettings(name, consumer);
    const oauth = oauthModeOf(registered, row.authMode);
    if (oauth) {
      const { settings, settingsKey } = await this.effectiveOAuthSettings(row, oauth, resolved, consumer);
      try {
        resolved.oauth = await this.tokens.access({
          name,
          scope: scopeOf(name),
          grant: oauth.grant,
          settings,
          settingsKey,
          consumer,
          acl: this.aclOf(row),
        });
      } catch (err) {
        if (err instanceof OAuthSignInRequiredError) throw new ConnectionError(409, err.message, true);
        if (err instanceof OAuthError) throw new ConnectionError(502, err.message);
        throw err;
      }
    }
    const { httpAccess, mailAccess } = registered.definition;
    const base = { ...resolved };
    if (httpAccess) resolved.http = await httpAccess(base);
    const capabilities = connectionCapabilities(registered.definition, resolved);
    if (mailAccess && capabilities.some((c) => MAIL_CAPABILITIES.includes(c))) {
      resolved.mail = await mailAccess(base);
    }
    return resolved;
  }

  /**
   * What an OAuth2 sign-in of a connection needs: its grant and settings, with
   * the client secret read as the core.
   *
   * @param name - Connection name
   * @returns The sign-in target
   * @throws {ConnectionError} 404 when there is no such connection or its type is not available, 400 when its sign-in method is no OAuth2 sign-in, 503 when the vault is off
   */
  async oauthSignInTarget(name: string): Promise<OAuthSignInTarget> {
    const { row, registered, resolved } = await this.resolveSettings(name, CONNECTION_CORE_CONSUMER);
    const oauth = oauthModeOf(registered, row.authMode);
    if (!oauth) throw new ConnectionError(400, `Connection "${name}" does not sign in with OAuth2`);
    if (!this.getVault()) throw new ConnectionError(503, "Secret vault not available");
    const effective = await this.effectiveOAuthSettings(row, oauth, resolved, CONNECTION_CORE_CONSUMER);
    const discover = oauth.discover;
    return {
      name,
      scope: scopeOf(name),
      acl: this.aclOf(row),
      grant: oauth.grant,
      settings: effective.settings,
      ownSettings: effective.own,
      settingsKey: effective.settingsKey,
      grantedScopes: this.authStateOf(row)?.grantedScopes ?? [],
      ...(effective.discovered ? { discovered: effective.discovered } : {}),
      ...(discover ? { discover: (context) => discover(effective.own, context) } : {}),
    };
  }

  /**
   * The OAuth2 settings of a connection: its own, and, while the sign-in state
   * belongs to them, with the settings the sign-in discovered laid over them.
   * A discovered client secret is read through the vault as the consumer.
   *
   * @param row - The stored row
   * @param oauth - The OAuth2 part of its sign-in method
   * @param resolved - Its resolved settings and secrets
   * @param consumer - Consumer identity (vault ACL and audit)
   * @returns Own and effective settings, the fingerprint, and the discovery
   * @throws {ConnectionError} 403 when the consumer may not read the discovered client secret
   */
  private async effectiveOAuthSettings(
    row: ConnectionRow,
    oauth: ConnectionOAuthMode,
    resolved: ResolvedConnection,
    consumer: string,
  ): Promise<EffectiveOAuthSettings> {
    const own = oauth.settings(resolved);
    const settingsKey = oauthSettingsKey(oauth.grant, own);
    const state = this.authStateOf(row);
    const stored = state?.settingsKey === settingsKey ? state.discovered : undefined;
    if (!stored) return { own, settingsKey, settings: own };
    let clientSecret: string | undefined;
    const vault = this.getVault();
    if (vault?.listKeys(scopeOf(row.name)).includes(OAUTH_SECRET_KEYS.clientSecret)) {
      const resolution = await vault.resolve(scopeOf(row.name), OAUTH_SECRET_KEYS.clientSecret, consumer);
      if (!resolution.granted) {
        throw new ConnectionError(403, `"${consumer}" may not use connection "${row.name}" (${resolution.reason})`);
      }
      clientSecret = resolution.value ?? undefined;
    }
    return {
      own,
      settingsKey,
      settings: withDiscovery(own, stored, clientSecret),
      discovered: { ...stored, ...(clientSecret ? { clientSecret } : {}) },
    };
  }

  /**
   * Stores the tokens of a finished OAuth2 sign-in and sets the status: `ok`,
   * or `missing_scopes` when the provider granted less than needed.
   *
   * @param name - Connection name
   * @param settingsKey - Fingerprint of the settings the sign-in started with
   * @param tokens - The tokens from the provider
   * @param discovery - Settings the sign-in discovered at its start, stored with the tokens
   * @returns The signed-in account (when known) and the scopes still missing
   * @throws {ConnectionError} 409 when the connection changed during the sign-in, as {@link oauthSignInTarget}
   */
  async completeOAuthSignIn(
    name: string,
    settingsKey: string,
    tokens: TokenSet,
    discovery?: ConnectionOAuthDiscovery,
  ): Promise<{ account?: string; missingScopes: string[] }> {
    const target = await this.oauthSignInTarget(name);
    if (target.settingsKey !== settingsKey) {
      throw new ConnectionError(409, `Connection "${name}" was changed during the sign-in; sign in again`);
    }
    const settings = discovery
      ? withDiscovery(target.ownSettings, discovery, discovery.clientSecret)
      : target.ownSettings;
    const state = await this.tokens.store({ ...target, settings }, tokens, discovery);
    const missing = missingScopes(target.settings, state.grantedScopes);
    this.db
      .update(connections)
      .set({
        authState: JSON.stringify(state),
        status: missing.length > 0 ? "missing_scopes" : "ok",
        lastError: null,
        lastTestedAt: this.now(),
      })
      .where(eq(connections.name, name))
      .run();
    logger.info(`Connection "${name}" signed in${state.account ? ` as ${state.account}` : ""}`);
    this.notifyChange();
    return { ...(state.account ? { account: state.account } : {}), missingScopes: missing };
  }

  /**
   * Resolves a connection's settings and secrets, without OAuth2 tokens and
   * HTTP access: the shared part of {@link resolve} and {@link oauthSignInTarget}.
   *
   * @param name - Connection name
   * @param consumer - Consumer identity
   * @returns The row, its type, and the resolved settings
   * @throws {ConnectionError} As {@link resolve}
   */
  private async resolveSettings(
    name: string,
    consumer: string,
  ): Promise<{ row: ConnectionRow; registered: RegisteredConnectionType; resolved: ResolvedConnection }> {
    let row = this.row(name);
    if (!row) throw new ConnectionError(404, `Connection not found: ${name}`);
    const consumers = parseJson<string[]>(row.consumers, []);
    const allowed =
      consumer === CONNECTION_CORE_CONSUMER || consumers.some((pattern) => matchesPattern(consumer, pattern));
    if (!allowed) throw new ConnectionError(403, `"${consumer}" may not use connection "${name}"`);

    const registered = this.types.get(row.type);
    if (!registered) throw new ConnectionError(404, `Connection type "${row.type}" is not available`);
    row = await this.decideNetworkAccess(row, registered);

    const { secretKeys } = fieldLayout(registered, row.authMode);
    const secrets: Record<string, string> = {};
    if (secretKeys.length > 0) {
      const vault = this.getVault();
      if (!vault) throw new ConnectionError(503, "Secret vault not available");
      for (const key of secretKeys) {
        const resolution = await vault.resolve(scopeOf(name), key, consumer);
        if (!resolution.granted) {
          throw new ConnectionError(403, `"${consumer}" may not use connection "${name}" (${resolution.reason})`);
        }
        if (resolution.value !== null) secrets[key] = resolution.value;
      }
    }
    const resolved: ResolvedConnection = {
      name,
      type: row.type,
      authMode: row.authMode,
      config: parseJson<Record<string, unknown>>(row.config, {}),
      secrets,
    };
    return { row, registered, resolved };
  }

  /**
   * Tests a connection with its type's test and stores the result as its
   * status: `ok`, `error`, `needs_reauth` when an OAuth2 sign-in is needed, or
   * `missing_scopes` when it works but lacks needed scopes.
   *
   * @param name - Connection name
   * @returns The test result
   * @throws {ConnectionError} 404 when there is no such connection, 400 when its type cannot test
   */
  async test(name: string): Promise<ConnectionTestResult> {
    const row = this.row(name);
    if (!row) throw new ConnectionError(404, `Connection not found: ${name}`);
    const registered = this.types.get(row.type);
    const testFn = registered?.definition.test;
    if (registered && !testFn) throw new ConnectionError(400, `Connection type "${row.type}" cannot be tested`);

    let result: ConnectionTestResult;
    let status: ConnectionStatus;
    try {
      if (!testFn) throw new Error(`Connection type "${row.type}" is not available`);
      const resolved = await this.resolve(name, CONNECTION_CORE_CONSUMER);
      result = await testFn(resolved, { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
      status = result.ok ? "ok" : "error";
      const oauth = oauthModeOf(registered, row.authMode);
      if (result.ok && oauth && resolved.oauth) {
        if (missingScopes(oauth.settings(resolved), resolved.oauth.scopes).length > 0) status = "missing_scopes";
      }
    } catch (err) {
      result = { ok: false, message: err instanceof Error ? err.message : String(err) };
      status = err instanceof ConnectionError && err.signInRequired ? "needs_reauth" : "error";
    }

    this.setStatus(name, status, result.ok ? null : (result.message ?? "Test failed"));
    this.notifyChange();
    return result;
  }

  /**
   * Stores a connection's status and last error, as of now.
   *
   * @param name - Connection name
   * @param status - The new status
   * @param lastError - The error, or null
   */
  private setStatus(name: string, status: ConnectionStatus, lastError: string | null): void {
    this.db
      .update(connections)
      .set({ status, lastError, lastTestedAt: this.now() })
      .where(eq(connections.name, name))
      .run();
  }

  /**
   * Stores a connection's OAuth2 sign-in state.
   *
   * @param name - Connection name
   * @param state - The new state
   */
  private setAuthState(name: string, state: OAuthState): void {
    this.db
      .update(connections)
      .set({ authState: JSON.stringify(state) })
      .where(eq(connections.name, name))
      .run();
  }

  /**
   * Reads a connection's OAuth2 sign-in state.
   *
   * @param row - The stored row, or undefined
   * @returns The state, or null when not signed in
   */
  private authStateOf(row: ConnectionRow | undefined): OAuthState | null {
    if (!row?.authState) return null;
    const state = parseJson<OAuthState | null>(row.authState, null);
    return state && typeof state.settingsKey === "string" && Array.isArray(state.grantedScopes) ? state : null;
  }

  /**
   * The ACL of a connection's secrets: the core plus its consumers.
   *
   * @param row - The stored row
   * @returns The consumer patterns
   */
  private aclOf(row: ConnectionRow): string[] {
    return [CONNECTION_CORE_CONSUMER, ...parseJson<string[]>(row.consumers, [])];
  }

  /**
   * Reads a connection's row.
   *
   * @param name - Connection name
   * @returns The row, or undefined
   */
  private row(name: string): ConnectionRow | undefined {
    return this.db.select().from(connections).where(eq(connections.name, name)).get();
  }

  /**
   * Looks up an available connection type.
   *
   * @param type - Type identifier
   * @returns The type
   * @throws {ConnectionError} 400 when no available type has that name
   */
  private requireType(type: string): RegisteredConnectionType {
    const registered = this.types.get(type);
    if (!registered) throw new ConnectionError(400, `Unknown connection type: ${type}`);
    return registered;
  }

  /**
   * Refuses to save a connection that leads into the internal network without
   * allowing it. A name that does not resolve passes: its requests are checked
   * again anyway.
   *
   * @param registered - The connection type
   * @param authMode - The sign-in method
   * @param config - The validated plain settings
   * @throws {ConnectionError} 400 naming the internal address
   */
  private async refusePrivateAddress(
    registered: RegisteredConnectionType,
    authMode: string,
    config: Record<string, unknown>,
  ): Promise<void> {
    if (config.allowPrivateNetwork === true) return;
    const targets = await this.targetsOf(registered, authMode, config);
    const internal = targets.find((target) => target);
    if (internal) throw new ConnectionError(400, privateTargetMessage(internal));
  }

  /**
   * Looks up where the addresses of a connection lead.
   *
   * @param registered - The connection type
   * @param authMode - The sign-in method
   * @param config - Plain settings
   * @returns For each address what {@link findPrivateTarget} found
   */
  private targetsOf(registered: RegisteredConnectionType, authMode: string, config: Record<string, unknown>) {
    const urls = registered.definition.addresses?.({ authMode, config }) ?? [];
    return Promise.all(urls.filter((url) => url !== "").map((url) => findPrivateTarget(url, this.resolveHost)));
  }

  /**
   * Gives a connection stored before the setting `allowPrivateNetwork` existed
   * its value: on when one of its addresses is internal now, so it keeps
   * working, else off. Decided only once; every later write stores the setting.
   *
   * @param row - The stored row
   * @param registered - Its type
   * @returns The row, with the setting
   */
  private async decideNetworkAccess(row: ConnectionRow, registered: RegisteredConnectionType): Promise<ConnectionRow> {
    const config = parseJson<Record<string, unknown>>(row.config, {});
    if (!registered.definition.addresses || Object.hasOwn(config, "allowPrivateNetwork")) return row;
    const targets = await this.targetsOf(registered, row.authMode, config);
    const allowPrivateNetwork = targets.some((target) => target);
    if (allowPrivateNetwork) logger.info(`Connection "${row.name}" is in the internal network; it stays allowed`);
    else if (targets.includes(undefined)) {
      logger.warn(
        `Connection "${row.name}": its address does not resolve, so the internal network is not allowed; if it is internal, turn on "Allow internal network" on the Connections page`,
      );
    }
    // Only while the settings are the ones just checked: a save in the meantime wins.
    this.db
      .update(connections)
      .set({ config: JSON.stringify({ ...config, allowPrivateNetwork }) })
      .where(and(eq(connections.name, row.name), eq(connections.config, row.config)))
      .run();
    return this.row(row.name) ?? row;
  }

  /**
   * Decides the setting `allowPrivateNetwork` for all connections stored before
   * it existed (see {@link decideNetworkAccess}). Called at boot; connections
   * used earlier, or whose type appears later, are decided on first use.
   */
  async decideAllNetworkAccess(): Promise<void> {
    const rows = this.db.select().from(connections).all();
    await Promise.all(
      rows.map(async (row) => {
        const registered = this.types.get(row.type);
        if (registered) await this.decideNetworkAccess(row, registered);
      }),
    );
  }

  /**
   * Validates a write against the type and works out what to store.
   *
   * @param registered - The connection type
   * @param input - The written settings
   * @param stored - Secret keys currently stored for the connection
   * @returns The validated plain settings, description and consumers, the secrets to write, and the stored secrets to remove
   * @throws {ConnectionError} 400 on invalid input
   */
  private planWrite(
    registered: RegisteredConnectionType,
    input: ConnectionWrite,
    stored: string[],
  ): {
    config: Record<string, unknown>;
    description: string | null;
    consumers: string[];
    write: Record<string, string>;
    remove: string[];
  } {
    if (!Object.hasOwn(registered.definition.authModes, input.authMode)) {
      throw new ConnectionError(400, `Connection type "${registered.type}" has no sign-in method "${input.authMode}"`);
    }
    const layout = fieldLayout(registered, input.authMode);
    if (layout.secretKeys.length > 0 && !this.getVault()) throw new ConnectionError(503, "Secret vault not available");

    // Optional parts the connection lacks: their other fields (e.g. a default) mean nothing and are dropped.
    const given = structuredClone(input.config ?? {});
    const groups = registered.definition.fieldGroups ?? [];
    const lacking = groups.filter((group) => !hasFieldGroup(group, given));
    if (groups.length > 0 && lacking.length === groups.length) {
      const options = groups.map((group) => `${group.label} ("${group.key}")`).join(", ");
      throw new ConnectionError(400, `Invalid settings: at least one of these is needed: ${options}`);
    }
    const dropped = new Set(lacking.flatMap((group) => group.fields));
    for (const key of dropped) delete given[key];

    // Plain settings: exactly the type's plain fields, defaults applied.
    const plainKeys = layout.plainKeys.filter((key) => !dropped.has(key));
    const plainSchema = Type.Object(Object.fromEntries(plainKeys.map((key) => [key, layout.properties[key]!])), {
      additionalProperties: false,
    });
    const config = Value.Default(plainSchema, given) as Record<string, unknown>;
    if (!Value.Check(plainSchema, config)) {
      throw new ConnectionError(400, `Invalid settings: ${formatValidationErrors(plainSchema, config)}`);
    }

    // Secrets: only the mode's secret fields; required ones must end up stored.
    const write: Record<string, string> = {};
    const remove = stored.filter((key) => !layout.secretKeys.includes(key));
    for (const [key, value] of Object.entries(input.secrets ?? {})) {
      if (!layout.secretKeys.includes(key)) {
        throw new ConnectionError(400, `"${key}" is not a secret field of sign-in method "${input.authMode}"`);
      }
      if (value === null) {
        if (layout.requiredKeys.has(key)) throw new ConnectionError(400, `"${key}" is required`);
        if (stored.includes(key)) remove.push(key);
        continue;
      }
      if (!Value.Check(layout.properties[key]!, value)) {
        throw new ConnectionError(400, `Invalid value for "${key}"`);
      }
      write[key] = value;
    }
    for (const key of layout.secretKeys) {
      if (layout.requiredKeys.has(key) && !(key in write) && !stored.includes(key)) {
        throw new ConnectionError(400, `"${key}" is required`);
      }
    }

    for (const pattern of input.consumers) {
      if (!isValidConsumerPattern(pattern)) throw new ConnectionError(400, `Invalid consumer pattern: ${pattern}`);
    }
    const description = input.description?.trim() || null;
    if (description && description.length > MAX_DESCRIPTION_LENGTH) {
      throw new ConnectionError(400, `Description is longer than ${MAX_DESCRIPTION_LENGTH} characters`);
    }

    return { config, description, consumers: [...new Set(input.consumers)], write, remove };
  }

  /**
   * Writes and removes a connection's secrets, and sets the ACL of all its
   * secrets to its consumers (plus the core).
   *
   * @param name - Connection name
   * @param write - Secrets to store
   * @param remove - Secret keys to remove
   * @param consumers - The connection's consumer patterns
   * @param actor - Consumer identity of the writer, for the audit log
   * @throws {ConnectionError} 503 when secrets are to be written but the vault is off
   */
  private async writeSecrets(
    name: string,
    write: Record<string, string>,
    remove: string[],
    consumers: string[],
    actor: string,
  ): Promise<void> {
    const vault = this.getVault();
    if (!vault) {
      if (Object.keys(write).length > 0) throw new ConnectionError(503, "Secret vault not available");
      return;
    }
    const scope = scopeOf(name);
    const acl = [CONNECTION_CORE_CONSUMER, ...consumers];
    if (Object.keys(write).length > 0) await vault.bulkUpsert(scope, write, acl, { skipOwnerPattern: true });
    for (const key of remove) vault.remove(scope, key, actor);
    vault.updateScopeAcl(scope, acl, actor);
  }

  /**
   * Turns a row into the API shape.
   *
   * @param row - The stored row
   * @returns The connection without secret values
   */
  private toInfo(row: ConnectionRow): ConnectionInfo {
    const registered = this.types.get(row.type);
    const config = parseJson<Record<string, unknown>>(row.config, {});
    const oauth = this.oauthInfoOf(row, oauthModeOf(registered, row.authMode), config);
    return {
      name: row.name,
      type: row.type,
      authMode: row.authMode,
      description: row.description ?? undefined,
      config,
      secretsSet: (this.getVault()?.listKeys(scopeOf(row.name)) ?? []).filter((key) => !isTokenKey(key)),
      consumers: parseJson<string[]>(row.consumers, []),
      status: row.status as ConnectionStatus,
      lastError: row.lastError,
      lastTestedAt: row.lastTestedAt,
      capabilities: registered ? connectionCapabilities(registered.definition, { authMode: row.authMode, config }) : [],
      typeAvailable: registered !== undefined,
      ...(oauth ? { oauth } : {}),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /**
   * The OAuth2 sign-in state of a connection, for the API.
   *
   * @param row - The stored row
   * @param mode - The OAuth2 part of its sign-in method, or undefined
   * @param config - Its plain settings
   * @returns The sign-in state, or undefined when the method is no OAuth2 sign-in
   */
  private oauthInfoOf(
    row: ConnectionRow,
    mode: ConnectionOAuthMode | undefined,
    config: Record<string, unknown>,
  ): ConnectionOAuthInfo | undefined {
    if (!mode) return undefined;
    const state = this.authStateOf(row);
    const appOnly = mode.grant === "clientCredentials";
    return {
      grant: mode.grant,
      signedIn: appOnly || state !== null,
      account: state?.account ?? null,
      grantedScopes: state?.grantedScopes ?? [],
      missingScopes:
        state && !appOnly ? missingScopes(mode.settings({ config, secrets: {} }), state.grantedScopes) : [],
      signedInAt: state?.signedInAt ?? null,
    };
  }
}
