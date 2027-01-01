/**
 * The core OAuth2 connection types: one per provider template (Google,
 * Microsoft, GitHub) and one for any other provider (`oauth2`). Each signs in
 * HTTP requests with its access token (capability `http`), so `http-request`
 * works with all of them. Google and Microsoft connections whose scopes allow
 * mail also get the capabilities `imap`, `pop3` and `smtp`, and sign in to the
 * provider's mail servers with XOAUTH2.
 *
 * A type's sign-in methods are the grants the provider supports. The core runs
 * the sign-in, stores and refreshes the tokens (see `oauth/tokens.ts`); the
 * types only describe the endpoints and fields.
 *
 * @module
 */

import {
  type ConnectionTestResult,
  HTTP_CAPABILITY,
  type IMAP_CAPABILITY,
  type OAuthGrant,
  type POP3_CAPABILITY,
  type SMTP_CAPABILITY,
} from "@shared/connections";
import { type TObject, type TProperties, Type } from "@sinclair/typebox";
import { safeFetch } from "@src/utils/safeFetch";
import { testMailAccess } from "./mailType";
import type {
  ConnectionAuthModeDefinition,
  ConnectionCapabilityInput,
  ConnectionHttpAccess,
  ConnectionMailAccess,
  ConnectionOAuthSettings,
  ConnectionTypeDefinition,
  MailServerAccess,
  ResolvedConnection,
} from "./types";

/** Pattern of an endpoint or base URL field. */
const URL_PATTERN = "^https?://[^\\s/?#]+[^\\s]*$";

/** Labels and descriptions of the grants, as sign-in methods. */
const GRANT_TEXT: Record<OAuthGrant, { label: string; description: string }> = {
  authorizationCode: {
    label: "Sign in in the browser",
    description: "You sign in at the provider; it sends the browser back to Palim (authorization code with PKCE).",
  },
  deviceCode: {
    label: "Sign in with a code",
    description: "You enter a short code at the provider's page, on any device. No redirect address needed.",
  },
  clientCredentials: {
    label: "App only (client credentials)",
    description: "The app signs in as itself with its client secret, without a user.",
  },
};

/** Whether a grant's sign-in method asks for the client secret. */
type SecretRule = "required" | "optional" | "none";

/**
 * The client secret field of a sign-in method.
 *
 * @param rule - Whether the secret is required, optional, or not asked for
 * @param extra - Further fields of the method, before the secret
 * @returns The fields of the method, or undefined when it has none
 */
function clientSecretFields(rule: SecretRule, extra: TProperties = {}): TObject | undefined {
  if (rule === "none" && Object.keys(extra).length === 0) return undefined;
  const secret = Type.String({ title: "Client secret", minLength: 1, sensitive: true });
  const properties: TProperties = { ...extra };
  if (rule === "required") properties.clientSecret = secret;
  if (rule === "optional") {
    properties.clientSecret = Type.Optional(
      Type.String({
        title: "Client secret",
        description: "Needed for app-only sign-in; leave empty for a public client",
        sensitive: true,
      }),
    );
  }
  return Type.Object(properties);
}

/**
 * Reads a string setting.
 *
 * @param config - Plain settings
 * @param key - Setting key
 * @returns The trimmed value, or an empty string
 */
function setting(config: Record<string, unknown>, key: string): string {
  const value = config[key];
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Splits the `scopes` setting (separated by spaces or commas).
 *
 * @param config - Plain settings
 * @returns The scopes
 */
function scopesOf(config: Record<string, unknown>): string[] {
  return [
    ...new Set(
      setting(config, "scopes")
        .split(/[\s,]+/)
        .filter((scope) => scope !== ""),
    ),
  ];
}

/**
 * The HTTP access of an OAuth2 connection: its base URL and the access token
 * as bearer token.
 *
 * @param connection - The resolved connection
 * @returns Base URL and `Authorization` header
 * @throws If the connection has no access token or no base URL
 */
function oauthHttpAccess(connection: ResolvedConnection): ConnectionHttpAccess {
  if (!connection.oauth) throw new Error(`Connection "${connection.name}" is not signed in`);
  const baseUrl = setting(connection.config, "baseUrl");
  if (!baseUrl) throw new Error(`Connection "${connection.name}" has no base URL`);
  return {
    baseUrl,
    headers: { Authorization: `Bearer ${connection.oauth.accessToken}` },
    query: {},
    ...(connection.config.allowPrivateNetwork === true ? { allowPrivateNetwork: true } : {}),
  };
}

/**
 * Tests an OAuth2 connection: resolving it already got a valid access token
 * (refreshing it when needed), so the test reports who is signed in. A
 * connection with mail capabilities also signs in to its mail servers.
 *
 * @param connection - The resolved connection
 * @param options - Abort signal for the time limit
 * @returns The test result
 */
async function testOAuthConnection(
  connection: ResolvedConnection,
  options: { signal: AbortSignal },
): Promise<ConnectionTestResult> {
  if (!connection.oauth) return { ok: false, message: "Not signed in" };
  const signedIn = connection.oauth.account ? `Signed in as ${connection.oauth.account}` : "Access token received";
  if (!connection.mail) return { ok: true, message: signedIn };
  const mail = await testMailAccess(connection.mail, options.signal);
  return { ok: mail.ok, message: `${signedIn}; ${mail.message}` };
}

/** A mail server of a provider: host, port, and how the connection is protected. */
type ProviderMailServer = Pick<MailServerAccess, "host" | "port" | "security">;

/** The mail servers of a provider, and the scope each needs. */
type ProviderMail = Partial<
  Record<
    typeof IMAP_CAPABILITY | typeof POP3_CAPABILITY | typeof SMTP_CAPABILITY,
    ProviderMailServer & { scope: string }
  >
>;

/**
 * The mail capabilities a connection's scopes give.
 *
 * @param mail - The provider's mail servers
 * @param config - Plain settings
 * @returns The capabilities whose scope is among the connection's scopes
 */
function mailCapabilitiesOf(mail: ProviderMail, config: Record<string, unknown>): string[] {
  const scopes = scopesOf(config);
  return Object.entries(mail)
    .filter(([, server]) => server && scopes.includes(server.scope))
    .map(([capability]) => capability);
}

/**
 * The mail servers of an OAuth2 connection, signed in with its access token as
 * the signed-in account.
 *
 * @param mail - The provider's mail servers
 * @param connection - The resolved connection
 * @returns A server for each mail capability the connection's scopes give
 * @throws If the connection is not signed in or the signed-in account is unknown
 */
function oauthMailAccess(mail: ProviderMail, connection: ResolvedConnection): ConnectionMailAccess {
  if (!connection.oauth) throw new Error(`Connection "${connection.name}" is not signed in`);
  const user = connection.oauth.account;
  if (!user) {
    throw new Error(`Connection "${connection.name}" does not know the signed-in account; sign in again`);
  }
  const access: ConnectionMailAccess = {};
  for (const capability of mailCapabilitiesOf(mail, connection.config) as Array<keyof ProviderMail>) {
    const server = mail[capability]!;
    access[capability] = {
      host: server.host,
      port: server.port,
      security: server.security,
      allowSelfSigned: false,
      user,
      accessToken: connection.oauth.accessToken,
    };
  }
  return access;
}

/** A provider template: what differs between the OAuth2 connection types. */
interface ProviderTemplate {
  /** Type identifier. */
  type: string;
  /** Type label. */
  label: string;
  /** Type description. */
  description: string;
  /** Icon of the type. */
  icon: ConnectionTypeDefinition["icon"];
  /** Fields before `clientId` (e.g. the tenant). */
  leadingFields?: TProperties;
  /** Default of the `scopes` field. */
  defaultScopes: string;
  /** Description of the `scopes` field. */
  scopesDescription: string;
  /** Default of the `baseUrl` field (no default: required). */
  defaultBaseUrl?: string;
  /**
   * The provider's mail servers: a connection whose scopes include a server's
   * scope gets that mail capability and signs in to the server with XOAUTH2.
   */
  mail?: ProviderMail;
  /**
   * The endpoints the operator enters and Palim requests. Set for a provider
   * that may be in the internal network: its connections get the field
   * `allowPrivateNetwork`.
   *
   * @param config - Plain settings
   * @returns The endpoint URLs (the base URL is added)
   */
  enteredEndpoints?: (config: Record<string, unknown>) => string[];
  /** The supported grants with their client secret rule and own fields, in display order. */
  grants: Partial<Record<OAuthGrant, { secret: SecretRule; fields?: TProperties }>>;
  /**
   * The provider part of a connection's OAuth2 settings.
   *
   * @param config - Plain settings
   * @param grant - The sign-in method's grant
   * @returns Endpoints and provider specifics (client and scopes are added by the caller)
   */
  settings: (
    config: Record<string, unknown>,
    grant: OAuthGrant,
  ) => Omit<ConnectionOAuthSettings, "clientId" | "clientSecret" | "scopes">;
}

/**
 * Builds a connection type from a provider template.
 *
 * @param template - The provider template
 * @returns The connection type
 */
function oauthConnectionType(template: ProviderTemplate): ConnectionTypeDefinition {
  const fields: TProperties = {
    ...template.leadingFields,
    clientId: Type.String({
      title: "Client ID",
      description: "Of the app registration at the provider",
      minLength: 1,
    }),
    scopes: Type.String({
      title: "Scopes",
      description: template.scopesDescription,
      default: template.defaultScopes,
    }),
    baseUrl: Type.String({
      title: "API base URL",
      description: "Address the request paths are relative to",
      pattern: URL_PATTERN,
      ...(template.defaultBaseUrl ? { default: template.defaultBaseUrl } : {}),
    }),
  };
  const endpoints = template.enteredEndpoints;
  if (endpoints) {
    fields.allowPrivateNetwork = Type.Boolean({
      title: "Allow internal network",
      description:
        "The API and the endpoints may be in your own network (localhost, 192.168.x.x, …). Off: only public addresses are contacted",
      default: false,
    });
  }
  const addresses: Pick<ConnectionTypeDefinition, "addresses"> = endpoints
    ? { addresses: ({ config }) => [setting(config, "baseUrl"), ...endpoints(config)] }
    : {};
  const authModes: Record<string, ConnectionAuthModeDefinition> = {};
  for (const [grant, rule] of Object.entries(template.grants) as [
    OAuthGrant,
    { secret: SecretRule; fields?: TProperties },
  ][]) {
    authModes[grant] = {
      ...GRANT_TEXT[grant],
      fields: clientSecretFields(rule.secret, rule.fields),
      oauth: {
        grant,
        settings: ({ config, secrets }) => ({
          ...template.settings(config, grant),
          clientId: setting(config, "clientId"),
          clientSecret: secrets.clientSecret || undefined,
          scopes: scopesOf(config),
        }),
      },
    };
  }
  const mail = template.mail;
  if (!mail) {
    return {
      label: template.label,
      description: template.description,
      icon: template.icon,
      capabilities: [HTTP_CAPABILITY],
      fields: Type.Object(fields),
      ...addresses,
      authModes,
      test: testOAuthConnection,
      httpAccess: oauthHttpAccess,
    };
  }
  return {
    label: template.label,
    description: template.description,
    icon: template.icon,
    capabilities: [HTTP_CAPABILITY, ...Object.keys(mail)],
    capabilitiesOf: ({ config }: ConnectionCapabilityInput) => [HTTP_CAPABILITY, ...mailCapabilitiesOf(mail, config)],
    fields: Type.Object(fields),
    ...addresses,
    authModes,
    test: testOAuthConnection,
    httpAccess: oauthHttpAccess,
    mailAccess: (connection) => oauthMailAccess(mail, connection),
  };
}

/** Google scope aliases: Google reports `email` and `profile` by their full names. */
const GOOGLE_SCOPE_ALIASES: Record<string, string> = {
  email: "https://www.googleapis.com/auth/userinfo.email",
  profile: "https://www.googleapis.com/auth/userinfo.profile",
};

/** The Google scope for full mail access (IMAP, POP3, SMTP). */
const GOOGLE_MAIL_SCOPE = "https://mail.google.com/";

/** Resource prefix of the Exchange Online mail scopes (IMAP, POP3, SMTP). */
const OUTLOOK_SCOPE_PREFIX = "https://outlook.office.com/";

/** Prefix Microsoft leaves out of Microsoft Graph scopes when it reports them. */
const GRAPH_SCOPE_PREFIX = "https://graph.microsoft.com/";

/**
 * Reads the login of a GitHub user (GitHub has no ID token).
 *
 * @param accessToken - The access token
 * @returns The login, or undefined
 */
async function githubLogin(accessToken: string): Promise<string | undefined> {
  const response = await safeFetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Palim",
    },
    maxBytes: 256 * 1024,
    timeoutMs: 10_000,
  });
  if (response.status !== 200) return undefined;
  const login = (JSON.parse(response.text()) as { login?: unknown }).login;
  return typeof login === "string" ? login : undefined;
}

/**
 * The hostname of a URL setting, for the endpoints an operator entered.
 *
 * @param url - The URL, or an empty string
 * @returns The hostname, or nothing when the URL is empty or invalid
 */
function hostOf(url: string): string[] {
  try {
    return url ? [new URL(url).hostname] : [];
  } catch {
    return [];
  }
}

/** Google: Gmail, Drive, Calendar and the other Google APIs. */
const GOOGLE: ProviderTemplate = {
  type: "google",
  label: "Google",
  description: "Google APIs (Gmail, Drive, Calendar, …) with an OAuth app from the Google Cloud console.",
  icon: "GoogleLogoIcon",
  defaultScopes: "",
  scopesDescription:
    "Separated by spaces, e.g. https://www.googleapis.com/auth/drive.readonly. https://mail.google.com/ gives Gmail over IMAP, POP3 and SMTP. Palim adds openid and email to show the account.",
  defaultBaseUrl: "https://www.googleapis.com",
  mail: {
    imap: { host: "imap.gmail.com", port: 993, security: "tls", scope: GOOGLE_MAIL_SCOPE },
    pop3: { host: "pop.gmail.com", port: 995, security: "tls", scope: GOOGLE_MAIL_SCOPE },
    smtp: { host: "smtp.gmail.com", port: 465, security: "tls", scope: GOOGLE_MAIL_SCOPE },
  },
  // Google always wants the client secret, also for installed apps.
  grants: { authorizationCode: { secret: "required" }, deviceCode: { secret: "required" } },
  settings: () => ({
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    deviceCodeUrl: "https://oauth2.googleapis.com/device/code",
    extraScopes: ["openid", "email"],
    // offline + consent: Google returns a refresh token only on a fresh consent.
    authParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
    normalizeScope: (scope) => GOOGLE_SCOPE_ALIASES[scope] ?? scope,
  }),
};

/** Microsoft: Microsoft Graph and other Entra ID protected APIs. */
const MICROSOFT: ProviderTemplate = {
  type: "microsoft",
  label: "Microsoft",
  description: "Microsoft Graph (Outlook, OneDrive, Teams, …) with an app registration in Microsoft Entra ID.",
  icon: "WindowsLogoIcon",
  leadingFields: {
    tenant: Type.String({
      title: "Tenant",
      description:
        "Directory (tenant) ID or domain; common for any account, organizations for work accounts only. App-only sign-in needs the tenant ID.",
      pattern: "^[A-Za-z0-9.-]+$",
      default: "common",
    }),
  },
  defaultScopes: "User.Read",
  scopesDescription:
    "Separated by spaces, e.g. User.Read Mail.Read. App-only sign-in: https://graph.microsoft.com/.default. Mail over IMAP, POP3 or SMTP needs a connection of its own with https://outlook.office.com/IMAP.AccessAsUser.All, …/POP.AccessAsUser.All or …/SMTP.Send.",
  defaultBaseUrl: "https://graph.microsoft.com/v1.0",
  mail: {
    imap: {
      host: "outlook.office365.com",
      port: 993,
      security: "tls",
      scope: `${OUTLOOK_SCOPE_PREFIX}IMAP.AccessAsUser.All`,
    },
    pop3: {
      host: "outlook.office365.com",
      port: 995,
      security: "tls",
      scope: `${OUTLOOK_SCOPE_PREFIX}POP.AccessAsUser.All`,
    },
    smtp: {
      host: "smtp.office365.com",
      port: 587,
      security: "starttls",
      scope: `${OUTLOOK_SCOPE_PREFIX}SMTP.Send`,
    },
  },
  grants: {
    authorizationCode: { secret: "optional" },
    deviceCode: { secret: "none" },
    clientCredentials: { secret: "required" },
  },
  settings: (config, grant) => {
    const tenant = setting(config, "tenant") || "common";
    const base = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
    return {
      authUrl: `${base}/authorize`,
      tokenUrl: `${base}/token`,
      deviceCodeUrl: `${base}/devicecode`,
      // offline_access brings the refresh token; app-only tokens take no user scopes.
      extraScopes: grant === "clientCredentials" ? [] : ["offline_access", "openid", "email"],
      authParams: { prompt: "select_account" },
      normalizeScope: (scope) =>
        scope.startsWith(GRAPH_SCOPE_PREFIX) ? scope.slice(GRAPH_SCOPE_PREFIX.length) : scope,
    };
  },
};

/** GitHub: the GitHub REST API with an OAuth app or GitHub app. */
const GITHUB: ProviderTemplate = {
  type: "github",
  label: "GitHub",
  description: "The GitHub API with an OAuth app or GitHub App.",
  icon: "GithubLogoIcon",
  defaultScopes: "",
  scopesDescription: "Separated by spaces, e.g. repo read:user. Empty for public data only.",
  defaultBaseUrl: "https://api.github.com",
  // The web flow needs the client secret even with PKCE; the device flow does not.
  grants: { authorizationCode: { secret: "required" }, deviceCode: { secret: "none" } },
  settings: () => ({
    authUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    deviceCodeUrl: "https://github.com/login/device/code",
    account: githubLogin,
  }),
};

/** Any other OAuth2 provider, with its endpoints entered by hand. */
const CUSTOM: ProviderTemplate = {
  type: "oauth2",
  label: "OAuth2 (other provider)",
  description: "Any API that signs in with OAuth2; you enter the provider's endpoints.",
  icon: "KeyIcon",
  leadingFields: {
    tokenUrl: Type.String({ title: "Token endpoint", pattern: URL_PATTERN }),
  },
  defaultScopes: "",
  scopesDescription: "Separated by spaces. Add offline_access if the provider needs it for a refresh token.",
  grants: {
    authorizationCode: {
      secret: "optional",
      fields: { authUrl: Type.String({ title: "Authorization endpoint", pattern: URL_PATTERN }) },
    },
    deviceCode: {
      secret: "optional",
      fields: { deviceCodeUrl: Type.String({ title: "Device authorization endpoint", pattern: URL_PATTERN }) },
    },
    clientCredentials: { secret: "required" },
  },
  // The browser opens the authorization endpoint, not Palim.
  enteredEndpoints: (config) => [setting(config, "tokenUrl"), setting(config, "deviceCodeUrl")],
  settings: (config) => {
    const authUrl = setting(config, "authUrl");
    const tokenUrl = setting(config, "tokenUrl");
    const deviceCodeUrl = setting(config, "deviceCodeUrl");
    return {
      authUrl: authUrl || undefined,
      tokenUrl,
      deviceCodeUrl: deviceCodeUrl || undefined,
      allowHosts:
        config.allowPrivateNetwork === true ? [...new Set([...hostOf(tokenUrl), ...hostOf(deviceCodeUrl)])] : [],
    };
  },
};

/** The core OAuth2 connection types, keyed by type. */
export const OAUTH_CONNECTION_TYPES: Readonly<Record<string, ConnectionTypeDefinition>> = Object.fromEntries(
  [GOOGLE, MICROSOFT, GITHUB, CUSTOM].map((template) => [template.type, oauthConnectionType(template)]),
);
