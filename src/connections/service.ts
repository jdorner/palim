/**
 * Connection service: stores connections, keeps their secrets in the secret
 * vault, hands out their access data to allowed consumers, and tests them.
 *
 * The plain settings live in the `connections` table. The secret settings live
 * in the vault under the scope `connection:<name>`, one row per field, with the
 * connection's consumers as ACL. `{{secret.KEY}}` cannot reach those rows (see
 * {@link SecretVault.resolveByKey}); only {@link ConnectionService.resolve} does.
 *
 * @module
 */

import {
  CONNECTION_NAME_PATTERN,
  type ConnectionInfo,
  type ConnectionStatus,
  type ConnectionTestResult,
  requiredFieldKeys,
  sensitiveFieldKeys,
} from "@shared/connections";
import { type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { isValidConsumerPattern, matchesPattern } from "@src/secrets/acl";
import { SecretVault } from "@src/secrets/vault";
import { formatValidationErrors } from "@src/utils/validation";
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import { connections } from "./schema";
import type { ConnectionTypeRegistry, RegisteredConnectionType } from "./typeRegistry";
import type { ResolvedConnection } from "./types";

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
   * @param status - HTTP status for the API (400, 403, 404, 409, 503)
   * @param message - English explanation
   */
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 503,
    message: string,
  ) {
    super(message);
    this.name = "ConnectionError";
  }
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

  /**
   * @param db - The shared Drizzle database
   * @param getVault - Returns the secret vault, or undefined when it is disabled
   * @param types - The connection type lookup
   */
  constructor(db: BunSQLiteDatabase<any>, getVault: () => SecretVault | undefined, types: ConnectionTypeRegistry) {
    this.db = db;
    this.getVault = getVault;
    this.types = types;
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
    await this.writeSecrets(name, plan.write, plan.remove, input.consumers, actor);

    const now = Date.now();
    this.db
      .insert(connections)
      .values({
        name,
        type: input.type,
        authMode: input.authMode,
        description: plan.description,
        config: JSON.stringify(plan.config),
        consumers: JSON.stringify(plan.consumers),
        status: "untested",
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
   * settings or the secrets resets the status to `untested`.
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
    const stored = this.getVault()?.listKeys(scopeOf(name)) ?? [];
    const plan = this.planWrite(registered, input, stored);
    await this.writeSecrets(name, plan.write, plan.remove, input.consumers, actor);

    const configJson = JSON.stringify(plan.config);
    const changed =
      input.authMode !== row.authMode ||
      configJson !== row.config ||
      Object.keys(plan.write).length > 0 ||
      plan.remove.length > 0;
    this.db
      .update(connections)
      .set({
        authMode: input.authMode,
        description: plan.description,
        config: configJson,
        consumers: JSON.stringify(plan.consumers),
        ...(changed ? { status: "untested", lastError: null, lastTestedAt: null } : {}),
        updatedAt: Date.now(),
      })
      .where(eq(connections.name, name))
      .run();
    logger.info(`Connection "${name}" updated`);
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
   * @returns The resolved connection
   * @throws {ConnectionError} 404 when there is no such connection or its type is not available, 403 when the consumer is not allowed, 503 when the vault is needed but off
   */
  async resolve(name: string, consumer: string): Promise<ResolvedConnection> {
    const row = this.row(name);
    if (!row) throw new ConnectionError(404, `Connection not found: ${name}`);
    const consumers = parseJson<string[]>(row.consumers, []);
    const allowed =
      consumer === CONNECTION_CORE_CONSUMER || consumers.some((pattern) => matchesPattern(consumer, pattern));
    if (!allowed) throw new ConnectionError(403, `"${consumer}" may not use connection "${name}"`);

    const registered = this.types.get(row.type);
    if (!registered) throw new ConnectionError(404, `Connection type "${row.type}" is not available`);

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
    const httpAccess = registered.definition.httpAccess;
    if (httpAccess) resolved.http = await httpAccess({ ...resolved });
    return resolved;
  }

  /**
   * Tests a connection with its type's test and stores the result as its status.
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
    try {
      if (!testFn) throw new Error(`Connection type "${row.type}" is not available`);
      const resolved = await this.resolve(name, CONNECTION_CORE_CONSUMER);
      result = await testFn(resolved, { signal: AbortSignal.timeout(TEST_TIMEOUT_MS) });
    } catch (err) {
      result = { ok: false, message: err instanceof Error ? err.message : String(err) };
    }

    const status: ConnectionStatus = result.ok ? "ok" : "error";
    this.db
      .update(connections)
      .set({ status, lastError: result.ok ? null : (result.message ?? "Test failed"), lastTestedAt: Date.now() })
      .where(eq(connections.name, name))
      .run();
    return result;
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

    // Plain settings: exactly the type's plain fields, defaults applied.
    const plainSchema = Type.Object(Object.fromEntries(layout.plainKeys.map((key) => [key, layout.properties[key]!])), {
      additionalProperties: false,
    });
    const config = Value.Default(plainSchema, structuredClone(input.config ?? {})) as Record<string, unknown>;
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
    return {
      name: row.name,
      type: row.type,
      authMode: row.authMode,
      description: row.description ?? undefined,
      config: parseJson<Record<string, unknown>>(row.config, {}),
      secretsSet: this.getVault()?.listKeys(scopeOf(row.name)) ?? [],
      consumers: parseJson<string[]>(row.consumers, []),
      status: row.status as ConnectionStatus,
      lastError: row.lastError,
      lastTestedAt: row.lastTestedAt,
      capabilities: registered ? [...registered.definition.capabilities] : [],
      typeAvailable: registered !== undefined,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
