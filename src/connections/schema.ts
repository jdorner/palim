/**
 * Drizzle ORM schema for the connections table.
 *
 * Holds the plain (non-secret) part of every connection. Secret settings live
 * in the secret vault under the scope `connection:<name>`.
 *
 * @module
 */

import { integer, sqliteTable, text, unique } from "drizzle-orm/sqlite-core";

/**
 * SQLite table for connections. One row per connection, identified by its
 * unique name.
 */
export const connections = sqliteTable(
  "connections",
  {
    /** Auto-incrementing primary key. */
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** Unique connection name (lowercase, digits, dashes), used by workflows. */
    name: text("name").notNull(),
    /** Connection type identifier (e.g. "http"). */
    type: text("type").notNull(),
    /** Selected sign-in method of the type (e.g. "bearer"). */
    authMode: text("auth_mode").notNull(),
    /** Optional human-readable description. */
    description: text("description"),
    /** JSON object of the plain (non-secret) settings. */
    config: text("config").notNull(),
    /** JSON array of consumer patterns allowed to use the connection's secrets. */
    consumers: text("consumers").notNull(),
    /** Result of the last test: "untested", "ok" or "error". */
    status: text("status").notNull(),
    /** Error message of the last failed test. */
    lastError: text("last_error"),
    /** Epoch timestamp (ms) of the last test. */
    lastTestedAt: integer("last_tested_at"),
    /**
     * JSON of the OAuth2 sign-in state (account, granted scopes, settings
     * fingerprint); null when not signed in. The tokens live in the vault.
     */
    authState: text("auth_state"),
    /** Epoch timestamp (ms) of creation. */
    createdAt: integer("created_at").notNull(),
    /** Epoch timestamp (ms) of the last change. */
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [unique("uq_connections_name").on(table.name)],
);
