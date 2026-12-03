/**
 * Backend types of connections: the definition a connection type is
 * registered with, and the resolved access data handed to its users.
 *
 * @module
 */

import type { TObject } from "@sinclair/typebox";
// Relative imports: this module is part of the public extension types (see
// src/extensions/publicTypes.ts), which must resolve without path aliases.
import type { ConnectionTestResult } from "../../shared/connections";
import type { StepIconName } from "../../shared/extensions";

/** One sign-in method of a connection type. */
export interface ConnectionAuthModeDefinition {
  /** Human-readable label. Translatable via `connectionTypes.<type>.authModes.<id>.label`. */
  label: string;
  /** Optional one-line explanation. */
  description?: string;
  /**
   * TypeBox object schema of the mode's own settings. Mark secret properties
   * with `sensitive: true`: they are stored in the secret vault, never listed
   * and shown as password inputs.
   */
  fields?: TObject;
}

/** The access data of a connection, with its secrets decrypted. */
export interface ResolvedConnection {
  /** Connection name. */
  name: string;
  /** Connection type identifier. */
  type: string;
  /** Selected sign-in method. */
  authMode: string;
  /** Plain (non-secret) settings. */
  config: Record<string, unknown>;
  /** Secret settings, decrypted. Keys without a stored value are absent. */
  secrets: Record<string, string>;
  /**
   * How to sign in HTTP requests with the connection; set for types with the
   * capability `http` (from {@link ConnectionTypeDefinition.httpAccess}).
   */
  http?: ConnectionHttpAccess;
}

/**
 * How a request to an HTTP API is signed in with a connection: what a type
 * with the capability `http` hands to steps such as `http-request`.
 */
export interface ConnectionHttpAccess {
  /** Address request paths are relative to (e.g. `https://api.example.com/v1`). */
  baseUrl: string;
  /** Headers that sign in a request (e.g. `Authorization`). */
  headers: Record<string, string>;
  /** Query parameters that sign in a request (e.g. an API key). */
  query: Record<string, string>;
}

/** Options for {@link ConnectionTypeDefinition.test}. */
export interface ConnectionTestOptions {
  /** Aborts the test (time limit). */
  signal: AbortSignal;
}

/**
 * A connection type: which settings a connection of the type has, how it signs
 * in, and how it is tested. Registered by the core or by an extension via
 * `ctx.connectionTypes.register()`.
 */
export interface ConnectionTypeDefinition {
  /** Human-readable label. Translatable via `connectionTypes.<type>.label`. */
  label: string;
  /** Optional one-line explanation. Translatable via `connectionTypes.<type>.description`. */
  description?: string;
  /** Optional icon from the shared icon registry. */
  icon?: StepIconName;
  /** What a connection of this type can be used for (e.g. `["http"]`). */
  capabilities: string[];
  /**
   * TypeBox object schema of the settings every sign-in method shares (e.g.
   * the base URL). Secret properties are marked `sensitive: true`.
   */
  fields?: TObject;
  /** The sign-in methods, keyed by mode id, in display order. At least one. */
  authModes: Record<string, ConnectionAuthModeDefinition>;
  /**
   * Checks that a connection works (e.g. sends one request). Should not throw:
   * a failure is returned as `{ ok: false, message }`; a throw counts as a
   * failure with the error's message.
   *
   * @param connection - The connection with its secrets
   * @param options - Abort signal for the time limit
   * @returns Whether the connection works, and a short message
   */
  test?: (connection: ResolvedConnection, options: ConnectionTestOptions) => Promise<ConnectionTestResult>;
  /**
   * Base URL, headers and query parameters that sign in an HTTP request with
   * the connection. Required for a type with the capability `http`: steps such
   * as `http-request` use it, whatever the type. Called each time the
   * connection is resolved; a throw fails the resolve.
   *
   * @param connection - The connection with its secrets (without `http`)
   * @returns The access for HTTP requests
   */
  httpAccess?: (connection: ResolvedConnection) => ConnectionHttpAccess | Promise<ConnectionHttpAccess>;
}

/** Options for resolving a connection's access data. */
export interface ConnectionResolveOptions {
  /**
   * Consumer identity the access is checked and audited for
   * (e.g. `workflow:daily-report`). Must be allowed by the connection's consumers.
   */
  consumer: string;
}
