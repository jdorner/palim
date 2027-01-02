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
 * Consumer identity of the agent (chat and workflow agent steps) when it uses
 * a connection through `curl --connection`. A connection is open to the agent
 * only when one of its consumer patterns matches it (`agent:sandbox`, `agent:*`
 * or `*`). Consumer identities always have the form `<prefix>:<name>`.
 */
export const AGENT_CONNECTION_CONSUMER = "agent:sandbox";

/**
 * Capability of connections that sign in HTTP requests. A connection type with
 * it provides a base URL plus auth headers and query parameters.
 */
export const HTTP_CAPABILITY = "http";

/** Capability of connections that read a mailbox over IMAP. */
export const IMAP_CAPABILITY = "imap";

/** Capability of connections that read a mailbox over POP3. */
export const POP3_CAPABILITY = "pop3";

/** Capability of connections that send mail over SMTP. */
export const SMTP_CAPABILITY = "smtp";

/**
 * The mail capabilities. A connection type with one of them hands out the
 * server, user and credential of each (see `ConnectionMailAccess`).
 */
export const MAIL_CAPABILITIES: readonly string[] = [IMAP_CAPABILITY, POP3_CAPABILITY, SMTP_CAPABILITY];

/**
 * Status of a connection.
 *
 * - `untested`: never tested, or changed since the last test
 * - `ok`: the last test (or OAuth2 sign-in) succeeded
 * - `error`: the last test failed (see `lastError`)
 * - `needs_reauth`: OAuth2 sign-in needed: never signed in, or the provider
 *   refused the stored grant (expired, revoked, settings changed)
 * - `missing_scopes`: signed in, but without every scope the connection needs
 *   (see `oauth.missingScopes`); signing in again extends the permission
 */
export type ConnectionStatus = "untested" | "ok" | "error" | "needs_reauth" | "missing_scopes";

/**
 * How an OAuth2 sign-in method signs in.
 *
 * - `authorizationCode`: the user signs in in the browser (authorization code with PKCE)
 * - `deviceCode`: the user enters a short code at the provider (device authorization)
 * - `clientCredentials`: the app signs in as itself, without a user
 */
export type OAuthGrant = "authorizationCode" | "deviceCode" | "clientCredentials";

/** Path of the public OAuth2 callback route (the redirect URI is the public base URL plus this). */
export const OAUTH_CALLBACK_PATH = "/api/connection-oauth/callback";

/**
 * Path of the public OAuth client metadata document (Client ID Metadata
 * Documents); its full URL is Palim's client ID at authorization servers that
 * support them.
 */
export const OAUTH_CLIENT_METADATA_PATH = "/api/connection-oauth/client-metadata.json";

/** The OAuth2 sign-in state of a connection. */
export interface ConnectionOAuthInfo {
  /** The sign-in method's grant. */
  grant: OAuthGrant;
  /** Whether tokens are stored (always true for `clientCredentials` with a client secret). */
  signedIn: boolean;
  /** The signed-in account (e.g. the e-mail address), when known. */
  account: string | null;
  /** Scopes granted at the last sign-in or refresh. */
  grantedScopes: string[];
  /** Scopes the connection needs but was not granted. */
  missingScopes: string[];
  /** Epoch ms of the last sign-in, or null. */
  signedInAt: number | null;
}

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
  /** The grant, when the method is an OAuth2 sign-in. */
  oauth?: { grant: OAuthGrant };
}

/**
 * An optional part of a connection's settings that the user adds as a whole,
 * e.g. the outgoing server of a mail account. A connection has the part when
 * its key field is filled in; a type with groups needs at least one of them.
 */
export interface ConnectionFieldGroup {
  /** Group identifier (e.g. `outgoing`). */
  id: string;
  /** Human-readable label. Translatable via `connectionTypes.<type>.groups.<id>`. */
  label: string;
  /** The field that decides whether a connection has the group (e.g. `smtpHost`); one of {@link fields}. */
  key: string;
  /** Keys of the shared plain fields that belong to the group, in no other group. */
  fields: string[];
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
  /** Parts of {@link fields} a connection may leave out, but not all of them. */
  fieldGroups?: ConnectionFieldGroup[];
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
  /** The OAuth2 sign-in state; set when the sign-in method is an OAuth2 sign-in. */
  oauth?: ConnectionOAuthInfo;
  /**
   * What the connection can be used for: its type's capabilities, narrowed by
   * its settings where the type says so (e.g. IMAP or POP3, mail scopes).
   * Empty when the type is unavailable.
   */
  capabilities: string[];
  /** False when no active extension provides the connection's type. */
  typeAvailable: boolean;
  /** Epoch ms of creation. */
  createdAt: number;
  /** Epoch ms of the last change. */
  updatedAt: number;
}

/**
 * Whether a connection signs in a user with OAuth2, so a user can sign it in
 * (or sign in again) in the browser.
 *
 * @param connection - The connection
 * @returns True for an OAuth2 sign-in with a user whose type is available
 */
export function signsInUser(connection: ConnectionInfo): boolean {
  return connection.oauth !== undefined && connection.oauth.grant !== "clientCredentials" && connection.typeAvailable;
}

/** Result of testing a connection. */
export interface ConnectionTestResult {
  /** Whether the connection works. */
  ok: boolean;
  /** Short explanation (e.g. `HTTP 200` or the error), English. */
  message?: string;
}

/**
 * Something outside the workflows that uses a connection, as an extension
 * reports it (e.g. an MCP server).
 */
export interface ConnectionUsageItem {
  /** Name of what uses the connection, shown next to the extension name (e.g. the MCP server name). */
  label: string;
  /** App route of the page that shows it, starting with `/` (e.g. `/mcp`). */
  route?: string;
}

/** A {@link ConnectionUsageItem} together with the extension that reported it. */
export interface ExtensionConnectionUsage extends ConnectionUsageItem {
  /** Name of the reporting extension. */
  extension: string;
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
 * Whether a connection has an optional part of its type's settings.
 *
 * @param group - The field group
 * @param config - The connection's plain settings
 * @returns True when the group's key field is filled in
 */
export function hasFieldGroup(group: ConnectionFieldGroup, config: Record<string, unknown>): boolean {
  const value = config[group.key];
  return typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null;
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
