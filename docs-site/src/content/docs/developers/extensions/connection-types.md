---
title: Custom Connection Types
description: Add connection types with their own fields, sign-in methods, and test, and resolve connections for a consumer.
sidebar:
  label: Connection Types
  order: 8
---

[Connections](/reference/connections/) hold the access data for outside services; the operator sets them up on the Connections page. The core provides the `http` type, the `mail` type, and the OAuth2 types `google`, `microsoft`, `github`, and `oauth2`. An extension can add its own type, e.g. for a service with a special sign-in:

```typescript
import { Type } from "@sinclair/typebox";

async initialize(ctx) {
  ctx.connectionTypes.register("telegram-bot", {
    label: "Telegram bot",
    description: "A bot account of the Telegram Bot API.",
    icon: "PaperPlaneTiltIcon", // one of STEP_ICON_NAMES
    capabilities: ["telegram"],
    authModes: {
      token: {
        label: "Bot token",
        fields: Type.Object({ token: Type.String({ title: "Bot token", minLength: 1, sensitive: true }) }),
      },
    },
    test: async (connection, { signal }) => {
      const res = await fetch(`https://api.telegram.org/bot${connection.secrets.token}/getMe`, { signal });
      return res.ok ? { ok: true, message: "Bot found" } : { ok: false, message: `HTTP ${res.status}` };
    },
  });
}
```

- **Names** use lowercase letters, digits, and dashes and are global. `register()` throws on a core type (`http`, `mail`, `google`, `microsoft`, `github`, `oauth2`), a name another extension registered, a missing label or capabilities, no sign-in method, a field that a sign-in method repeats from the shared `fields`, a field name starting with `oauth.` (reserved for tokens), an invalid `oauth` sign-in method, or invalid `fieldGroups`.
- **`fields`** (shared by all sign-in methods) and each method's `fields` are TypeBox objects. Mark secret properties `sensitive: true`: they are stored in the secret vault, never returned by the API, and shown as password inputs. The form translates field titles and descriptions through `connectionTypes.<type>.fields.<field>.title` / `.description` in the extension's catalogs; the type's label, description, and method labels and descriptions through `connectionTypes.<type>.label`, `.description`, `.authModes.<mode>.label`, and `.authModes.<mode>.description`.
- **`fieldGroups`** (optional) names parts of `fields` a connection may leave out, as the `mail` type does for its incoming and outgoing server: `[{ id, label, key, fields }]`. The form shows each group as a section with its own **Add** and **Remove** button. A connection has a group when its `key` field is filled in, and needs at least one group. The fields of a group it lacks are not stored, and `required` counts only within a group it has. A group holds shared plain fields only: no secrets and no fields of a sign-in method. The label is translated through `connectionTypes.<type>.groups.<id>`.
- **`test()`** gets the connection with its secrets and an abort signal (20 s limit). Return `{ ok, message }`; a throw counts as a failure with the error's message. Without `test`, the page offers no test for the type.
- **Capability `http`:** a type that has it must provide `httpAccess(connection)`, returning `{ baseUrl, headers, query }` that sign in a request, and optionally `allowSelfSigned: true` to accept untrusted TLS certificates of the base URL's origin, and `allowPrivateNetwork: true` when the base URL's host may be a private address. Without the latter, requests to an internal base URL are refused. `register()` throws without it. Steps such as `http-request` use only this, so they work with your type too. It runs on every resolve, so it may refresh a token.
- **Internal network:** for a type whose address the operator enters, add the boolean field `allowPrivateNetwork` (default `false`) to `fields`, return it from `httpAccess()`, and add `addresses({ authMode, config })`, returning the URLs Palim requests. Saving a connection with the field off is then refused when one of them is internal, and connections stored without the field get it on first use. `guardedFetch` from `@ext/sdk` makes checked requests for clients that stream responses; `safeFetch` is the choice for everything else.
- **Mail capabilities** (`imap`, `pop3`, `smtp`, exported as `IMAP_CAPABILITY` etc. from `@ext/sdk`): a type that has one must provide `mailAccess(connection)`, returning a server per mail capability: `{ host, port, security, allowSelfSigned, user }` plus `password` or `accessToken` (XOAUTH2). `register()` throws without it. It is called when a connection that has a mail capability is resolved, after the OAuth2 access token is fetched.
- **`capabilitiesOf(connection)`** (optional) narrows the capabilities per connection from its `authMode` and plain `config`, e.g. `imap` or `pop3` by a protocol field, or a capability only with a scope. Values not in `capabilities` are ignored, a throw counts as none. The result is what the connection lists, what connection fields offer, and what `ctx.resolveConnection()` checks.
- **OAuth2:** a sign-in method with `oauth: { grant, settings }` is an OAuth2 sign-in; see [OAuth2 Sign-in Methods](#oauth2-sign-in-methods).
- **Lifecycle:** the registration is removed when the extension is disabled. The connections of the type stay stored and listed ("type not available") and work again once the extension is back.

## OAuth2 Sign-in Methods


The core runs OAuth2 for any connection type: the sign-in on the Connections page, token storage in the vault, the refresh (cached, one at a time per connection, rotated refresh tokens stored), and the states `needs_reauth` and `missing_scopes`. A type only says, per sign-in method, which grant it uses and where the provider's endpoints are:

```typescript
ctx.connectionTypes.register("acme", {
  label: "Acme",
  capabilities: ["http"],
  fields: Type.Object({
    clientId: Type.String({ title: "Client ID", minLength: 1 }),
    scopes: Type.String({ title: "Scopes", default: "read" }),
  }),
  authModes: {
    browser: {
      label: "Sign in in the browser",
      fields: Type.Object({ clientSecret: Type.String({ title: "Client secret", minLength: 1, sensitive: true }) }),
      oauth: {
        grant: "authorizationCode", // or "deviceCode", "clientCredentials"
        settings: ({ config, secrets }) => ({
          authUrl: "https://acme.example/oauth/authorize",
          tokenUrl: "https://acme.example/oauth/token",
          clientId: String(config.clientId),
          clientSecret: secrets.clientSecret,
          scopes: String(config.scopes).split(" ").filter(Boolean),
          extraScopes: ["offline_access"],
        }),
      },
    },
  },
  httpAccess: (connection) => ({
    baseUrl: "https://api.acme.example",
    headers: { Authorization: `Bearer ${connection.oauth!.accessToken}` },
    query: {},
  }),
});
```

- **`settings()`** returns the endpoints (`authUrl` for `authorizationCode`, `deviceCodeUrl` for `deviceCode`, always `tokenUrl`), the client, the `scopes` the connection needs, and optionally `extraScopes` (asked for, not checked, e.g. `openid`), `authParams` (extra consent URL parameters), `allowHosts` (endpoint hosts that may be private addresses, for endpoints the operator entered), `normalizeScope` (so requested and granted scopes compare), and `account(accessToken)` (the account name when the provider sends no ID token). It must not throw when a secret is absent: the core also calls it without secrets to compare settings.
- **Resolving** such a connection gets a valid access token first; it is in `connection.oauth` (`accessToken`, granted `scopes`, `account`) for `test()`, `httpAccess()`, and the caller. Without a sign-in (or after the provider refused the grant) `resolve()` throws and the connection shows "Sign-in needed".
- **`resource`** in `settings()` is a resource indicator (RFC 8707): it is sent with the consent and every token request, and the tokens are bound to it like to the endpoints.
- **Tokens** are kept under the reserved vault keys `oauth.refreshToken` / `oauth.accessToken` of the connection, read with the resolving consumer (ACL and audit). They are dropped when the sign-in method, the client ID, an endpoint, or the resource changes.
- **`discover(settings, { redirectUri, clientMetadataUrl, previous, signal })`** (optional, `authorizationCode` only) finds the rest of the settings when a sign-in starts, for providers whose endpoints and client are not known beforehand. It returns `authUrl`, `tokenUrl`, `clientId`, `clientSecret`, `resource`, `extraScopes`, `allowHosts` (all optional) and an opaque `registration` note; these replace the same-named settings from `settings()`. The core stores them with the sign-in (the client secret under the vault key `oauth.clientSecret`) and uses them for the refresh. `previous` is the last sign-in's discovery with its client secret, so a registered client can be reused. `clientMetadataUrl` is the URL of Palim's public client metadata document, present only when `WEB_PUBLIC_URL` is `https`: return it as `clientId` to an authorization server that announces `client_id_metadata_document_supported`. A throw fails the sign-in with `502`. The MCP extension's `mcp` type uses it for metadata discovery, client metadata documents, and dynamic client registration.

## Using Connections

To use a connection, resolve it for the consumer you act for. The connection's consumers must allow it, and every secret read is audited:

```typescript
const github = await ctx.connections.resolve("github-api", { consumer: `workflow:${workflowName}` });
// github.config.baseUrl, github.secrets.token, github.http (types with the capability http),
// github.oauth.accessToken (OAuth2 sign-in methods), github.mail.imap (connections with a mail capability)
```

## Connection Fields in Step Types

A step type that needs access data asks for a connection by capability with `connectionField()` from `@ext/sdk`, and resolves it with `ctx.resolveConnection()` in `execute`. The engine resolves it for the step's workflow (consumer `workflow:<name>`) and refuses a connection without the capabilities:

```typescript
import { connectionField, connectionUrl, safeFetch } from "@ext/sdk";
import { Type } from "@sinclair/typebox";

const schema = Type.Object({
  connection: connectionField({ capabilities: ["http"], description: "API to call" }),
  path: Type.String({ title: "Path" }),
});

async execute(stepDef, ctx) {
  const connection = await ctx.resolveConnection!(stepDef.connection as string, ["http"]);
  const { baseUrl, headers, query, allowSelfSigned } = connection.http!;
  const url = connectionUrl(baseUrl, stepDef.path as string, query); // throws if the path leaves the base origin
  const res = await safeFetch(url, {
    headers,
    credentialHeaders: Object.keys(headers),
    allowHosts: [url.hostname],
    allowSelfSigned,
  });
  // ...
}
```

`connectionField()` returns a string schema with the annotation `connection: { capabilities }` and the connection name pattern (no templates). The core then:

- fills the field's `availableItems` with the fitting connections, so the editor shows a dropdown (with a link to the Connections page when none fits) and `workflow step-types <type>` lists them for the agent. No `ctx.dynamicItems` provider is needed; editors refresh when a connection changes;
- warns in the workflow validator when the named connection does not exist, its type is not available, it lacks a capability, or its consumers do not allow the workflow;
- lists the step under **Used by** on the Connections page.
