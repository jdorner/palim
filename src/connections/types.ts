/**
 * Backend types of connections: the definition a connection type is
 * registered with, and the resolved access data handed to its users.
 *
 * @module
 */

import type { TObject } from "@sinclair/typebox";
// Relative imports: this module is part of the public extension types (see
// src/extensions/publicTypes.ts), which must resolve without path aliases.
import type { ConnectionFieldGroup, ConnectionTestResult, OAuthGrant } from "../../shared/connections";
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
   * and shown as password inputs. Keys starting with `oauth.` are reserved.
   */
  fields?: TObject;
  /**
   * Makes the method an OAuth2 sign-in: the core runs the sign-in on the
   * connections page, keeps the tokens in the vault, refreshes the access
   * token, and hands it out as {@link ResolvedConnection.oauth}.
   */
  oauth?: ConnectionOAuthMode;
}

/** An OAuth2 sign-in method: which grant, and the provider settings of a connection. */
export interface ConnectionOAuthMode {
  /** How the user (or the app) signs in. */
  grant: OAuthGrant;
  /**
   * The endpoints, client and scopes of a connection, from its settings.
   * Must not throw when a secret is absent (it is called without secrets to
   * compare settings).
   *
   * @param connection - The connection's plain settings and secrets
   * @returns The OAuth2 settings
   */
  settings: (connection: Pick<ResolvedConnection, "config" | "secrets">) => ConnectionOAuthSettings;
  /**
   * Finds the rest of the settings when a sign-in starts, e.g. the endpoints by
   * metadata discovery and a client by dynamic client registration (as MCP
   * servers do). The result is stored with the sign-in and laid over
   * {@link settings} whenever the tokens are used; a new sign-in discovers
   * again. Only for the grant `authorizationCode`. A throw fails the sign-in
   * with its message.
   *
   * @param settings - The connection's settings from {@link settings} (the client ID may be empty)
   * @param context - Redirect URI, the previous discovery, abort signal
   * @returns The discovered settings
   */
  discover?: (
    settings: ConnectionOAuthSettings,
    context: ConnectionOAuthDiscoverContext,
  ) => Promise<ConnectionOAuthDiscovery>;
}

/** What {@link ConnectionOAuthMode.discover} gets besides the settings. */
export interface ConnectionOAuthDiscoverContext {
  /** The redirect URI the sign-in uses (to register a client with). */
  redirectUri: string;
  /**
   * URL of Palim's public client metadata document (Client ID Metadata
   * Documents): use it as client ID at an authorization server that announces
   * `client_id_metadata_document_supported`, instead of registering a client.
   * Absent when `WEB_PUBLIC_URL` is unset or not `https`.
   */
  clientMetadataUrl?: string;
  /**
   * The discovery of the last sign-in, when its settings were the same: reuse
   * its client registration when it still fits (e.g. same issuer and redirect URI).
   */
  previous?: ConnectionOAuthDiscovery;
  /** Aborts the discovery (time limit). */
  signal: AbortSignal;
}

/**
 * Settings found by {@link ConnectionOAuthMode.discover}. They replace the
 * same-named settings; `clientSecret` is kept in the vault, the rest with the
 * sign-in state.
 */
export interface ConnectionOAuthDiscovery {
  /** Authorization (consent) endpoint. */
  authUrl?: string;
  /** Token endpoint. */
  tokenUrl?: string;
  /** Client ID (e.g. from dynamic client registration). */
  clientId?: string;
  /** Client secret of a registered client, when the server issued one. */
  clientSecret?: string;
  /** Resource indicator to send (RFC 8707). */
  resource?: string;
  /** Scopes to ask for but not check (e.g. those the server advertises). */
  extraScopes?: string[];
  /** Endpoint hosts that may be private addresses. */
  allowHosts?: string[];
  /**
   * Opaque note of what the client was registered for (e.g. issuer and
   * redirect URI), for deciding about reuse in the next discovery.
   */
  registration?: string;
}

/** The OAuth2 settings of a connection. */
export interface ConnectionOAuthSettings {
  /** Authorization (consent) endpoint; needed by the grant `authorizationCode`. */
  authUrl?: string;
  /** Token endpoint. */
  tokenUrl: string;
  /** Device-authorization endpoint; needed by the grant `deviceCode`. */
  deviceCodeUrl?: string;
  /** Client ID of the app registration. */
  clientId: string;
  /** Client secret; absent for public clients. */
  clientSecret?: string;
  /** The scopes the connection needs. A grant without one of them is reported as missing permission. */
  scopes: string[];
  /** Scopes always asked for but not checked (e.g. `openid`, `offline_access`). */
  extraScopes?: string[];
  /**
   * Resource indicator (RFC 8707): the API the tokens are for (e.g. an MCP
   * server's URL). Sent with the consent and every token request, and part of
   * what the tokens are bound to.
   */
  resource?: string;
  /** Extra query parameters of the consent URL (e.g. `access_type=offline`). */
  authParams?: Record<string, string>;
  /** Endpoint hosts that may be private addresses (endpoints the operator entered). */
  allowHosts?: string[];
  /**
   * Brings a scope into the form the provider reports granted scopes in, so
   * requested and granted scopes compare (e.g. Google's `email`).
   *
   * @param scope - A scope
   * @returns The normalized scope
   */
  normalizeScope?: (scope: string) => string;
  /**
   * Finds the signed-in account's name when the ID token does not carry it
   * (e.g. GitHub's user API). A throw or undefined leaves it unknown.
   *
   * @param accessToken - The new access token
   * @returns The account name, or undefined
   */
  account?: (accessToken: string) => Promise<string | undefined>;
}

/** The OAuth2 access of a connection, for its users. */
export interface ConnectionOAuthAccess {
  /** A valid access token. */
  accessToken: string;
  /** The granted scopes. */
  scopes: string[];
  /** The signed-in account (e.g. the e-mail address), when known. */
  account?: string;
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
  /** The access token and scopes; set for an OAuth2 sign-in method. */
  oauth?: ConnectionOAuthAccess;
  /**
   * How to sign in HTTP requests with the connection; set for types with the
   * capability `http` (from {@link ConnectionTypeDefinition.httpAccess}).
   */
  http?: ConnectionHttpAccess;
  /**
   * The mail servers of the connection and how to sign in to them; set for a
   * connection with a mail capability (`imap`, `pop3`, `smtp`), from
   * {@link ConnectionTypeDefinition.mailAccess}.
   */
  mail?: ConnectionMailAccess;
}

/**
 * How a connection protects a mail server connection.
 *
 * - `tls`: TLS from the start (implicit TLS, e.g. IMAP port 993)
 * - `starttls`: plain connection upgraded with STARTTLS (e.g. SMTP port 587)
 * - `none`: no encryption (only for local test servers)
 */
export type MailSecurity = "tls" | "starttls" | "none";

/** One mail server of a connection, with the credential to sign in. */
export interface MailServerAccess {
  /** Host name. */
  host: string;
  /** Port. */
  port: number;
  /** How the connection is protected. */
  security: MailSecurity;
  /** Whether self-signed or otherwise untrusted TLS certificates are accepted. */
  allowSelfSigned: boolean;
  /** User name (often the e-mail address). */
  user: string;
  /** Password (LOGIN / AUTH PLAIN); set when the connection signs in with a password. */
  password?: string;
  /** OAuth2 access token (XOAUTH2); set when the connection signs in with OAuth2. */
  accessToken?: string;
}

/**
 * The mail servers of a connection: one per mail capability it has. Steps read
 * the server they need (e.g. `mail.imap`) and sign in with its password or
 * access token.
 */
export interface ConnectionMailAccess {
  /** IMAP server; set with the capability `imap`. */
  imap?: MailServerAccess;
  /** POP3 server; set with the capability `pop3`. */
  pop3?: MailServerAccess;
  /** SMTP server; set with the capability `smtp`. */
  smtp?: MailServerAccess;
}

/** The parts of a connection its capabilities may depend on. */
export interface ConnectionCapabilityInput {
  /** Selected sign-in method. */
  authMode: string;
  /** Plain (non-secret) settings. */
  config: Record<string, unknown>;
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
  /**
   * Whether self-signed or otherwise untrusted TLS certificates of the base
   * URL's origin are accepted. Pass it on to `safeFetch`. Default false.
   */
  allowSelfSigned?: boolean;
  /**
   * Whether the base URL's host may be a private, loopback or reserved address.
   * Users of the access put the host into `allowHosts` of `safeFetch` only
   * then. Default false.
   */
  allowPrivateNetwork?: boolean;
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
  /**
   * What a connection of this type can be used for (e.g. `["http"]`). With
   * {@link capabilitiesOf}, what it can be used for at most.
   */
  capabilities: string[];
  /**
   * The capabilities of one connection, when they depend on its settings (e.g.
   * IMAP or POP3, or the scopes it asks for). Values not in
   * {@link capabilities} are ignored; a throw counts as no capability. Without
   * it, every connection has all of {@link capabilities}.
   *
   * @param connection - The connection's sign-in method and plain settings
   * @returns The connection's capabilities
   */
  capabilitiesOf?: (connection: ConnectionCapabilityInput) => string[];
  /**
   * TypeBox object schema of the settings every sign-in method shares (e.g.
   * the base URL). Secret properties are marked `sensitive: true`.
   */
  fields?: TObject;
  /**
   * Parts of {@link fields} a connection may leave out, e.g. the incoming and
   * the outgoing server of a mail account. The form offers each with an "Add"
   * button. A connection has a group when its key field is filled in, and needs
   * at least one; the fields of a group it lacks are not stored, and `required`
   * counts only within a group it has.
   */
  fieldGroups?: ConnectionFieldGroup[];
  /**
   * The URLs Palim itself requests for a connection, for a type whose `fields`
   * have the boolean `allowPrivateNetwork`. Saving a connection with the field
   * off is refused when one of them leads into the internal network. A stored
   * connection without the field gets it on first use: on when one of them is
   * internal at that time.
   *
   * @param connection - The connection's sign-in method and plain settings
   * @returns The URLs; empty strings are ignored
   */
  addresses?: (connection: ConnectionCapabilityInput) => string[];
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
  /**
   * The mail servers of a connection and how to sign in to them. Required for
   * a type with a mail capability (`imap`, `pop3`, `smtp`); called when a
   * connection that has one is resolved. Should set a server for each mail
   * capability the connection has; a throw fails the resolve.
   *
   * @param connection - The connection with its secrets and OAuth2 access (without `http` and `mail`)
   * @returns The mail servers
   */
  mailAccess?: (connection: ResolvedConnection) => ConnectionMailAccess | Promise<ConnectionMailAccess>;
}

/** Options for resolving a connection's access data. */
export interface ConnectionResolveOptions {
  /**
   * Consumer identity the access is checked and audited for
   * (e.g. `workflow:daily-report`). Must be allowed by the connection's consumers.
   */
  consumer: string;
}
