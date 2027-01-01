/**
 * MCP server configuration persistence layer.
 *
 * Provides CRUD operations for MCP server entries in the `ext_mcp_servers`
 * table via Drizzle ORM.
 */

import { findPrivateTarget, type HostResolver } from "@ext/sdk";
import type { Logger } from "@ext/types";
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { mcpServers } from "./schema";
import type {
  McpServerDefinition,
  McpServerRow,
  ServerType,
  SseConfig,
  StreamableHttpConfig,
  TransportConfig,
} from "./types";

/**
 * Retrieves all MCP server rows from the database.
 *
 * @param db - Drizzle database instance
 * @returns Array of all server rows
 */
export function getAllServers(db: BunSQLiteDatabase<Record<string, unknown>>): McpServerDefinition[] {
  const rows = db.select().from(mcpServers).all();
  return rows.map((row) => parseServerRow(row as unknown as McpServerRow));
}

/**
 * Retrieves a single server by name.
 *
 * @param db - Drizzle database instance
 * @param name - Server name
 * @returns The server definition, or null if not found
 */
export function getServer(db: BunSQLiteDatabase<Record<string, unknown>>, name: string): McpServerDefinition | null {
  const row = db.select().from(mcpServers).where(eq(mcpServers.name, name)).get();
  if (!row) return null;
  return parseServerRow(row as unknown as McpServerRow);
}

/**
 * Inserts a new MCP server configuration.
 *
 * @param db - Drizzle database instance
 * @param name - Server name
 * @param type - Transport type
 * @param config - Transport configuration
 * @param enabled - Whether the server is active
 */
export function insertServer(
  db: BunSQLiteDatabase<Record<string, unknown>>,
  name: string,
  type: ServerType,
  config: TransportConfig,
  enabled = true,
): void {
  db.insert(mcpServers)
    .values({
      name,
      type,
      config: JSON.stringify(config),
      enabled,
      createdAt: Date.now(),
    })
    .run();
}

/**
 * Updates an existing MCP server configuration.
 *
 * @param db - Drizzle database instance
 * @param name - Server name to update
 * @param updates - Fields to update
 */
export function updateServer(
  db: BunSQLiteDatabase<Record<string, unknown>>,
  name: string,
  updates: {
    type?: ServerType;
    config?: TransportConfig;
    enabled?: boolean;
    toolsHash?: string | null;
    lastSyncedAt?: number | null;
    lastError?: string | null;
  },
): void {
  const values: Record<string, unknown> = {};

  if (updates.type !== undefined) values.type = updates.type;
  if (updates.config !== undefined) values.config = JSON.stringify(updates.config);
  if (updates.enabled !== undefined) values.enabled = updates.enabled;
  if (updates.toolsHash !== undefined) values.toolsHash = updates.toolsHash;
  if (updates.lastSyncedAt !== undefined) values.lastSyncedAt = updates.lastSyncedAt;
  if (updates.lastError !== undefined) values.lastError = updates.lastError;

  if (Object.keys(values).length > 0) {
    db.update(mcpServers).set(values).where(eq(mcpServers.name, name)).run();
  }
}

/**
 * Deletes an MCP server configuration by name.
 *
 * @param db - Drizzle database instance
 * @param name - Server name to delete
 */
export function deleteServer(db: BunSQLiteDatabase<Record<string, unknown>>, name: string): void {
  db.delete(mcpServers).where(eq(mcpServers.name, name)).run();
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Parses a raw database row into a typed {@link McpServerDefinition}.
 */
function parseServerRow(row: McpServerRow): McpServerDefinition {
  return {
    name: row.name,
    type: row.type as ServerType,
    config: JSON.parse(row.config) as TransportConfig,
    enabled: row.enabled,
    toolsHash: row.toolsHash,
    lastSyncedAt: row.lastSyncedAt,
    lastError: row.lastError,
  };
}

// ---------------------------------------------------------------------------
// Secret redaction
// ---------------------------------------------------------------------------

/** Placeholder that replaces `env` and `headers` values in API responses. */
export const REDACTED = "***";

/**
 * Checks the `url` of a Streamable HTTP or SSE config: it must parse as an
 * absolute http or https URL. Configs without a `url` (stdio) pass.
 *
 * @param config - Transport config from a request or an import entry
 * @returns An error message, or null when the URL is fine or absent
 */
export function serverUrlError(config: object): string | null {
  if (!Object.hasOwn(config, "url")) return null;
  const url = (config as { url: unknown }).url;
  if (typeof url !== "string" || !URL.canParse(url)) return "url must be an absolute http or https URL";
  const { protocol } = new URL(url);
  return protocol === "http:" || protocol === "https:" ? null : "url must be an absolute http or https URL";
}

/**
 * Checks a transport config against its transport type: a stdio config needs
 * a command; a Streamable HTTP or SSE config needs an absolute http(s) `url`,
 * or a `connection` (then the `url` is optional and relative to the
 * connection's address).
 *
 * @param type - Transport type
 * @param config - Transport config from a request
 * @returns The failed check (JSON path of the value and message), or null when the config fits
 */
export function transportConfigError(type: ServerType, config: object): { path: string; message: string } | null {
  const fields = config as Record<string, unknown>;
  if (type === "stdio") {
    return typeof fields.command === "string" && fields.command !== ""
      ? null
      : { path: "/config/command", message: "a stdio server needs a command" };
  }
  const hasConnection = typeof fields.connection === "string" && fields.connection !== "";
  if (hasConnection) {
    if (fields.url === undefined || fields.url === "") return null;
    return typeof fields.url === "string" ? null : { path: "/config/url", message: "url must be a string" };
  }
  if (fields.url === undefined || fields.url === "") {
    return { path: "/config/url", message: "an http or sse server needs a url or a connection" };
  }
  const urlError = serverUrlError(config);
  return urlError ? { path: "/config/url", message: urlError } : null;
}

/**
 * The URL a server is reached at by itself: that of a Streamable HTTP or SSE
 * server without a connection. Only such a server has `allowPrivateNetwork`.
 *
 * @param type - Transport type
 * @param config - Transport config
 * @returns The URL, or null for a stdio server or one that uses a connection
 */
export function ownUrl(type: ServerType, config: TransportConfig): string | null {
  if (type === "stdio") return null;
  const { url, connection } = config as StreamableHttpConfig | SseConfig;
  return !connection && url ? url : null;
}

/**
 * Makes `allowPrivateNetwork` explicit before a config is stored: false unless
 * it is set, and absent where it has no meaning. A stored server without it
 * dates from before the setting (see {@link decideNetworkAccess}).
 *
 * @param type - Transport type
 * @param config - Transport config from a request or an import entry
 * @returns The config to store
 */
export function withNetworkSetting(type: ServerType, config: TransportConfig): TransportConfig {
  const { allowPrivateNetwork, ...rest } = config as StreamableHttpConfig;
  if (ownUrl(type, config) === null) return rest as TransportConfig;
  return { ...rest, allowPrivateNetwork: allowPrivateNetwork === true };
}

/**
 * Gives the servers stored before the setting `allowPrivateNetwork` existed
 * its value: on when the server's address is internal now, so it keeps
 * working, else off. Decided only once; every later write stores the setting.
 *
 * @param db - Drizzle database instance
 * @param log - Logger, for servers whose address does not resolve
 * @param resolve - Hostname resolver (tests)
 */
export async function decideNetworkAccess(
  db: BunSQLiteDatabase<Record<string, unknown>>,
  log: Pick<Logger, "info" | "warn">,
  resolve?: HostResolver,
): Promise<void> {
  await Promise.all(
    getAllServers(db).map(async ({ name, type, config }) => {
      const url = ownUrl(type, config);
      if (url === null || Object.hasOwn(config, "allowPrivateNetwork")) return;
      const target = await findPrivateTarget(url, resolve);
      if (target) log.info(`MCP server "${name}" is in the internal network; it stays allowed`);
      else if (target === undefined) {
        log.warn(
          `MCP server "${name}": its address does not resolve, so the internal network is not allowed; if it is internal, turn on "Allow internal network" on the MCP Servers page`,
        );
      }
      updateServer(db, name, { config: { ...config, allowPrivateNetwork: Boolean(target) } as TransportConfig });
    }),
  );
}

/** The transport fields whose values may hold credentials (API keys, bearer tokens). */
const SECRET_FIELDS = ["env", "headers"] as const;

/**
 * Returns a copy of a server definition with every `env` and `headers` value
 * replaced by {@link REDACTED}. Keys stay visible so the UI can show which
 * variables and headers are set.
 *
 * @param server - Server definition as stored
 * @returns The definition safe to send to any signed-in user
 */
export function redactServer(server: McpServerDefinition): McpServerDefinition {
  const config: Record<string, unknown> = { ...server.config };
  for (const field of SECRET_FIELDS) {
    const values = config[field];
    if (values && typeof values === "object") {
      config[field] = Object.fromEntries(Object.keys(values).map((key) => [key, REDACTED]));
    }
  }
  return { ...server, config: config as TransportConfig };
}

/**
 * Puts the stored values back into an incoming config wherever a client sent
 * {@link REDACTED} for an `env` or `headers` key that the stored config has
 * in the same field. Other values, including a placeholder for a new key, are
 * kept as sent.
 *
 * @param incoming - Config from an update request
 * @param stored - Config currently stored for the server
 * @returns The config to persist
 */
export function restoreRedacted(incoming: TransportConfig, stored: TransportConfig): TransportConfig {
  const config: Record<string, unknown> = { ...incoming };
  for (const field of SECRET_FIELDS) {
    const values = config[field] as Record<string, string> | undefined;
    const storedValues = (stored as Record<string, unknown>)[field] as Record<string, string> | undefined;
    if (!values || !storedValues) continue;
    config[field] = Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        value === REDACTED && Object.hasOwn(storedValues, key) ? storedValues[key] : value,
      ]),
    );
  }
  return config as TransportConfig;
}

/**
 * Names of the servers that take their access from a connection.
 *
 * @param servers - The configured servers
 * @param connection - Connection name
 * @returns The names of the HTTP and SSE servers whose `connection` is the given one
 */
export function serversUsingConnection(servers: readonly McpServerDefinition[], connection: string): string[] {
  return servers
    .filter((server) => server.type !== "stdio" && (server.config as { connection?: string }).connection === connection)
    .map((server) => server.name);
}
