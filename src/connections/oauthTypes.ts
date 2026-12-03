/**
 * The core OAuth2 connection types: one per provider template (Google,
 * Microsoft, GitHub) and one for any other provider (`oauth2`). Each signs in
 * HTTP requests with its access token (capability `http`), so `http-request`
 * works with all of them.
 *
 * A type's sign-in methods are the grants the provider supports. The core runs
 * the sign-in, stores and refreshes the tokens (see `oauth/tokens.ts`); the
 * types only describe the endpoints and fields.
 *
 * @module
 */

import { HTTP_CAPABILITY, type OAuthGrant } from "@shared/connections";
import { type TObject, type TProperties, Type } from "@sinclair/typebox";
import { safeFetch } from "@src/utils/safeFetch";
import type {
  ConnectionAuthModeDefinition,
  ConnectionHttpAccess,
  ConnectionOAuthSettings,
  ConnectionTypeDefinition,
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
  return { baseUrl, headers: { Authorization: `Bearer ${connection.oauth.accessToken}` }, query: {} };
}

/**
 * Tests an OAuth2 connection: resolving it already got a valid access token
 * (refreshing it when needed), so the test reports who is signed in.
 *
 * @param connection - The resolved connection
 * @returns The test result
 */
async function testOAuthConnection(connection: ResolvedConnection): Promise<{ ok: boolean; message?: string }> {
  if (!connection.oauth) return { ok: false, message: "Not signed in" };
  return {
    ok: true,
    message: connection.oauth.account ? `Signed in as ${connection.oauth.account}` : "Access token received",
  };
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
  return {
    label: template.label,
    description: template.description,
    icon: template.icon,
    capabilities: [HTTP_CAPABILITY],
    fields: Type.Object(fields),
    authModes,
    test: testOAuthConnection,
    httpAccess: oauthHttpAccess,
  };
}

/** Google scope aliases: Google reports `email` and `profile` by their full names. */
const GOOGLE_SCOPE_ALIASES: Record<string, string> = {
  email: "https://www.googleapis.com/auth/userinfo.email",
  profile: "https://www.googleapis.com/auth/userinfo.profile",
};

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
    "Separated by spaces, e.g. https://www.googleapis.com/auth/drive.readonly. Palim adds openid and email to show the account.",
  defaultBaseUrl: "https://www.googleapis.com",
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
    "Separated by spaces, e.g. User.Read Mail.Read. App-only sign-in: https://graph.microsoft.com/.default",
  defaultBaseUrl: "https://graph.microsoft.com/v1.0",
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
  settings: (config) => {
    const authUrl = setting(config, "authUrl");
    const tokenUrl = setting(config, "tokenUrl");
    const deviceCodeUrl = setting(config, "deviceCodeUrl");
    return {
      authUrl: authUrl || undefined,
      tokenUrl,
      deviceCodeUrl: deviceCodeUrl || undefined,
      // The operator entered these endpoints, so they may be internal.
      allowHosts: [...new Set([...hostOf(authUrl), ...hostOf(tokenUrl), ...hostOf(deviceCodeUrl)])],
    };
  },
};

/** The core OAuth2 connection types, keyed by type. */
export const OAUTH_CONNECTION_TYPES: Readonly<Record<string, ConnectionTypeDefinition>> = Object.fromEntries(
  [GOOGLE, MICROSOFT, GITHUB, CUSTOM].map((template) => [template.type, oauthConnectionType(template)]),
);
