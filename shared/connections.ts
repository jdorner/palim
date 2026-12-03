/**
 * Connection types shared between backend and frontend.
 *
 * A connection is a named, reusable set of access data for an outside
 * service: a connection type (e.g. `http`), the sign-in method chosen for it
 * (`authMode`, e.g. `bearer`), the plain settings (e.g. the base URL) and the
 * secret settings (e.g. the token). Plain settings are stored with the
 * connection; secret settings live in the secret vault and never leave the
 * backend. Steps ask for connections by capability, not by type.
 *
 * @module
 */

import type { StepIconName } from "./extensions";

/**
 * Valid connection name: lowercase letters, digits and dashes, starting with a
 * letter, at most 64 characters. The name is how workflows refer to a
 * connection, so it cannot be changed after creation.
 */
export const CONNECTION_NAME_PATTERN = "^[a-z][a-z0-9-]{0,63}$";

/**
 * Valid connection type name: lowercase letters, digits and dashes, starting
 * with a letter (same rule as trigger types).
 */
export const CONNECTION_TYPE_PATTERN = "^[a-z][a-z0-9-]{0,63}$";

/**
 * Capability of connections that sign in HTTP requests. A connection type with
 * it provides a base URL plus auth headers and query parameters.
 */
export const HTTP_CAPABILITY = "http";

/**
 * Status of a connection.
 *
 * - `untested`: never tested, or changed since the last test
 * - `ok`: the last test succeeded
 * - `error`: the last test failed (see `lastError`)
 */
export type ConnectionStatus = "untested" | "ok" | "error";

/** One sign-in method of a connection type, as sent to the frontend. */
export interface ConnectionAuthModeInfo {
  /** Mode identifier (e.g. `bearer`). */
  id: string;
  /** Human-readable label. Translatable via `connectionTypes.<type>.authModes.<id>.label`. */
  label: string;
  /** Optional one-line explanation. */
  description?: string;
  /**
   * JSON Schema (object) of the mode's own settings. Properties marked
   * `sensitive: true` are secret and stored in the vault.
   */
  fields?: Record<string, unknown>;
}

/** A connection type, as sent to the frontend and listed for extensions. */
export interface ConnectionTypeInfo {
  /** Type identifier (e.g. `http`). */
  type: string;
  /** Human-readable label. Translatable via `connectionTypes.<type>.label`. */
  label: string;
  /** Optional one-line explanation. */
  description?: string;
  /** Optional icon from the shared icon registry. */
  icon?: StepIconName;
  /** What a connection of this type can be used for (e.g. `http`). */
  capabilities: string[];
  /**
   * JSON Schema (object) of the settings every sign-in method shares (e.g. the
   * base URL). Properties marked `sensitive: true` are secret.
   */
  fields?: Record<string, unknown>;
  /** The available sign-in methods, in display order. */
  authModes: ConnectionAuthModeInfo[];
  /** Whether the type can test a connection. */
  testable: boolean;
  /** Extension that registered the type, or null for a core type. */
  extensionName: string | null;
}

/** A stored connection, without any secret value. */
export interface ConnectionInfo {
  /** Unique name, used by workflows to refer to the connection. */
  name: string;
  /** Connection type identifier. */
  type: string;
  /** Selected sign-in method of the type. */
  authMode: string;
  /** Optional human-readable description. */
  description?: string;
  /** Plain (non-secret) settings. */
  config: Record<string, unknown>;
  /** Keys of the secret settings that have a stored value. */
  secretsSet: string[];
  /**
   * Who may use the connection's access data, as secret-vault consumer
   * patterns (e.g. `workflow:daily-report`, `workflow:*`).
   */
  consumers: string[];
  /** Result of the last test. */
  status: ConnectionStatus;
  /** Error message of the last failed test, or null. */
  lastError: string | null;
  /** Epoch ms of the last test, or null when never tested. */
  lastTestedAt: number | null;
  /** Capabilities of the connection's type (empty when the type is unavailable). */
  capabilities: string[];
  /** False when no active extension provides the connection's type. */
  typeAvailable: boolean;
  /** Epoch ms of creation. */
  createdAt: number;
  /** Epoch ms of the last change. */
  updatedAt: number;
}

/** Result of testing a connection. */
export interface ConnectionTestResult {
  /** Whether the connection works. */
  ok: boolean;
  /** Short explanation (e.g. `HTTP 200` or the error), English. */
  message?: string;
}

/**
 * Keys of the properties a JSON Schema object marks as secret (`sensitive: true`).
 *
 * @param schema - A JSON Schema object, or undefined
 * @returns The secret property keys, in schema order
 */
export function sensitiveFieldKeys(schema: Record<string, unknown> | undefined): string[] {
  const properties = schema?.properties;
  if (!properties || typeof properties !== "object") return [];
  return Object.entries(properties as Record<string, unknown>)
    .filter(([, prop]) => (prop as Record<string, unknown> | null)?.sensitive === true)
    .map(([key]) => key);
}

/**
 * Keys of the properties a JSON Schema object requires.
 *
 * @param schema - A JSON Schema object, or undefined
 * @returns The required property keys
 */
export function requiredFieldKeys(schema: Record<string, unknown> | undefined): string[] {
  const required = schema?.required;
  return Array.isArray(required) ? required.filter((k): k is string => typeof k === "string") : [];
}

/**
 * Schema annotation of a step config field that names a connection:
 * `connection: { capabilities: ["http"] }` on a string property. The core
 * fills `availableItems` with the names of the connections that have every
 * listed capability (editor dropdown, agent step docs), and the workflow
 * validator reports names that do not fit.
 */
export interface ConnectionFieldAnnotation {
  /** Capabilities the connection must have (all of them). */
  capabilities: string[];
}

/**
 * Reads the connection annotation of a JSON Schema property.
 *
 * @param prop - A JSON Schema property, or undefined
 * @returns The annotation, or null when the property does not name a connection
 */
export function connectionFieldOf(prop: unknown): ConnectionFieldAnnotation | null {
  if (prop === null || typeof prop !== "object") return null;
  const annotation = (prop as Record<string, unknown>).connection;
  if (annotation === null || typeof annotation !== "object") return null;
  const capabilities = (annotation as Record<string, unknown>).capabilities;
  if (!Array.isArray(capabilities)) return null;
  return { capabilities: capabilities.filter((c): c is string => typeof c === "string") };
}

/**
 * The capabilities a connection lacks for a field.
 *
 * @param have - The connection's capabilities
 * @param need - The capabilities the field asks for
 * @returns The missing capabilities, in the field's order (empty when it fits)
 */
export function missingCapabilities(have: readonly string[], need: readonly string[]): string[] {
  return need.filter((capability) => !have.includes(capability));
}
