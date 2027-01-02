---
title: Connections
description: Named, reusable access data for outside services - core types, permissions, storage in the secret vault, and the API.
---

## Overview

A **connection** is a named, reusable set of access data for an outside service: an HTTP API with a token, a user name and password, or an API key; an account at Google, Microsoft, GitHub, or another OAuth2 provider; or a mail account (IMAP or POP3, SMTP, or both). Connections are set up once on the **Connections** page and then referred to by name.

A connection consists of:

| Part            | Example                               | Stored where                                  |
| --------------- | ------------------------------------- | --------------------------------------------- |
| Name            | `github-api`                          | `connections` table                           |
| Type            | `http`                                | `connections` table                           |
| Sign-in method  | `bearer`                              | `connections` table                           |
| Plain settings  | `baseUrl: https://api.github.com`     | `connections` table (JSON)                    |
| Secret settings | `token: ghp_…`                        | [SecretVault](/reference/secrets/), encrypted |
| Consumers       | `workflow:daily-report`, `workflow:*` | `connections` table and the vault ACL         |
| OAuth2 tokens   | refresh token (or access token)       | [SecretVault](/reference/secrets/), encrypted |
| Sign-in state   | account, granted scopes               | `connections` table (JSON)                    |
| Status          | see [Status](#status)                 | `connections` table                           |

Connections belong to the core, not to an extension. Each connection type declares **capabilities** (e.g. `http`, `imap`); users of connections (workflow steps) ask for a capability, not for a specific type. A type may narrow the capabilities per connection by its settings: a mail account reading over POP3 has `pop3`, not `imap`, and a Google connection has `imap` only with the mail scope. The page and `workflow connections` show each connection's own capabilities.

## The Connections Page

The page lists every connection with its type, status, and the time of the last test. Users with the `secrets:write` permission can:

- **Add** a connection: pick a type and sign-in method; the form shows the type's fields. Secret fields are password inputs.
- **Edit** it: the name and type are fixed. Secret fields left empty keep their stored value. Changing the sign-in method removes the secrets of the old method.
- **Test** it: runs the type's test and stores the result as the status. Any change to the sign-in method, plain settings, or secrets resets the status to `untested`.
- **Sign in** an OAuth2 connection, and **extend its permission** when it lacks scopes; see [OAuth2](#oauth2).
- **Delete** it, together with its stored secrets and tokens.

### Status

| Status           | Meaning                                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| `untested`       | Never tested, or changed since the last test                                                            |
| `ok`             | The last test or OAuth2 sign-in succeeded                                                               |
| `error`          | The last test failed (see the last error)                                                               |
| `needs_reauth`   | OAuth2 sign-in needed: never signed in, the provider refused the grant, or the client/endpoints changed |
| `missing_scopes` | Signed in, but the provider did not grant every scope the connection needs                              |

The edit form also shows **Used by**: the workflow steps whose `connection` field names the connection, and what extensions report as using it (e.g. MCP servers, see [`ctx.connections.registerUsageProvider`](/developers/extensions/extension-context/#connections-ctxconnectiontypes-ctxconnections)).

## Using Connections in Workflows

A step names a connection in a **connection field**: a config field whose schema asks for capabilities (e.g. the `connection` field of [`http-request`](/reference/step-types/http-request/), which needs `http`). The value is the plain connection name, not a template:

```json5
"get-issue": {
  "type": "http-request",
  "connection": "github-api",
  "url": "/repos/acme/app/issues/{{trigger.payload.number}}",
  "method": "GET",
  "responseFormat": "json"
}
```

- **Editor:** a connection field is a dropdown of the connections that have every capability the field needs. When there is none, it links to the Connections page. Creating, changing, or deleting a connection refreshes open editors.
- **Agent:** `workflow step-types <type>` lists the fitting connections under each connection field, and `workflow connections [--capability <c>]` lists all connections (name, type, capabilities, status, base URL, consumers; never secrets).
- **Validation:** the workflow gets a warning on the step's field when the connection does not exist, its type is not available, it lacks a capability the field needs, or its consumers do not allow the workflow (`workflow:<name>`). For that last case the warnings banner of the workflow editor offers **Allow access**: after a confirmation it adds `workflow:<name>` to the connection's consumers and leaves its other settings alone. It needs `secrets:write`, like any change to a connection.
- **Run time:** the engine resolves the connection as consumer `workflow:<name>`, so the same checks apply; a refused connection fails the step. A [test run](/reference/workflows/definitions/#test-runs) of a version nobody approved resolves it as `workflow-test:<name>`, which grants for the workflow do not cover. Every secret read is audited.

## Using Connections from the Agent

With the [Web Fetch extension](/extensions/web-fetch/#apis-with-a-connection), the agent calls an HTTP API with a connection: `curl --connection <name> <path>`. The host adds the access data, so the agent never sees a token, and the request may only go to the connection's base URL. A connection is open to the agent when its consumers match `agent:sandbox` (`agent:sandbox`, `agent:*`, or `*`); `connections list` shows the agent which ones are.

## Setting Up a Connection from the Chat

When a workflow needs a connection, the agent can show it as a card in the chat (`present connection <name>`). If the connection does not exist yet, the agent passes a proposal (type, sign-in method, plain settings such as the base URL, consumers such as `workflow:<name>`) and the card shows the connection form prefilled from it. You enter the secret values in the card and create the connection; the agent cannot pass secret values, so tokens never go into the chat. For an existing connection the card shows its status and consumers, lets you edit it or sign it in, and offers **Allow** when the proposal names consumers the connection does not allow yet.

## Permissions

Connections follow the rules of [secrets](/reference/secrets/):

- Every operator can list and read connections. No secret value is ever returned by the API, only which secret fields are set.
- Creating, changing, testing, and deleting need `secrets:write` (admins by default).
- Using a connection's access data is controlled by its **consumers**, secret-vault consumer patterns such as `workflow:daily-report`, `workflow:*`, or `agent:*` (the agent's `curl --connection`). A connection without consumers can only be tested on the page. The core's own identity `core:connections` (used by the test) is always allowed.

## Storage

The secret settings are stored in the vault under the scope `connection:<name>`, one row per field, with the connection's consumers (plus `core:connections`) as ACL. These rows are excluded from `{{secret.KEY}}` lookups: a connection's secrets can only be read through the connection, with an ACL check and an audit log entry per field.

OAuth2 tokens live in the same scope under the reserved keys `oauth.refreshToken` and `oauth.accessToken`; they are not listed as secret fields. The sign-in state (account, granted scopes, a fingerprint of client and endpoints) is stored in the `auth_state` column. For a type that discovers its endpoints and registers a client at sign-in (e.g. `mcp`), the discovered endpoints and client ID are part of the sign-in state, and a client secret the provider issued is kept under `oauth.clientSecret`.

Without a vault (no master key), connections without secrets (sign-in method `none`) still work; saving a connection with secret fields, or signing in with OAuth2, answers `503`.

## OAuth2

The OAuth2 connection types sign in once on the Connections page; the core then keeps the tokens and hands out a valid access token whenever the connection is used. They have the capability `http` (the access token is sent as `Authorization: Bearer …`), so they work in `http-request` like an `http` connection.

### Provider Templates

| Type        | Provider                   | Sign-in methods                       | Fields                                          | Default base URL                   |
| ----------- | -------------------------- | ------------------------------------- | ----------------------------------------------- | ---------------------------------- |
| `google`    | Google APIs                | browser, code                         | client ID, scopes, base URL, client secret      | `https://www.googleapis.com`       |
| `microsoft` | Microsoft Graph / Entra ID | browser, code, app only               | tenant (default `common`), client ID, scopes, … | `https://graph.microsoft.com/v1.0` |
| `github`    | GitHub API                 | browser (with secret), code (without) | client ID, scopes, base URL                     | `https://api.github.com`           |
| `oauth2`    | Any other provider         | browser, code, app only               | token/authorization/device endpoints, …         | – (required)                       |

The sign-in methods are the OAuth2 grants:

- **Sign in in the browser** (`authorizationCode`, with PKCE): the page opens the provider's sign-in in a new tab; the provider sends the browser back to `<public base URL>/api/connection-oauth/callback`, which stores the tokens and returns to the Connections page. Register that **redirect address** with the provider's app (the form shows it). It is built from `WEB_PUBLIC_URL`, or from `WEB_SCHEME`/`WEB_HOST`/`WEB_PORT` when unset. When the redirect cannot reach Palim, copy the address from the provider's tab and paste it into the sign-in panel.
- **Sign in with a code** (`deviceCode`): the page shows a short code to enter at the provider's page on any device. No redirect address needed. (Google allows it only for some scopes, not for Gmail.)
- **App only** (`clientCredentials`): the app signs in as itself with its client secret, without a user; there is no sign-in step. For Microsoft Graph use the tenant ID and the scope `https://graph.microsoft.com/.default`.

Palim adds the scopes it needs for itself: `openid email` (Google, Microsoft) to show the account, `offline_access` (Microsoft) for the refresh token. Google is asked for `access_type=offline` and a fresh consent, as it returns a refresh token only then.

### Tokens and Refresh

- The refresh token is stored in the vault under the connection's scope (key `oauth.refreshToken`), with the connection's consumers as ACL. When the provider issues no refresh token (GitHub OAuth apps), the access token itself is stored (`oauth.accessToken`). App-only connections store no token.
- Access tokens are kept in memory until a minute before they expire. A connection refreshes once at a time: parallel steps share one token request. A refresh token the provider rotates (Microsoft does on every use) is stored before the new access token is used.
- When the provider refuses the grant (`invalid_grant`, `invalid_client`: revoked, expired, wrong secret), the connection becomes `needs_reauth` and its users fail with "sign in again". A provider that cannot be reached fails the step but keeps the sign-in.
- Changing the sign-in method, the client ID, or an endpoint (e.g. Microsoft's tenant) drops the tokens; the connection needs a new sign-in. Other changes (description, consumers, base URL, client secret, scopes) keep them.

### Mail over OAuth2

Google and Microsoft connections also read and send mail when their scopes allow it. They then get the mail capabilities and sign in to the provider's servers with XOAUTH2, as the signed-in account:

| Type        | Scope                                              | Capability | Server                              |
| ----------- | -------------------------------------------------- | ---------- | ----------------------------------- |
| `google`    | `https://mail.google.com/`                         | `imap`     | `imap.gmail.com:993` (TLS)          |
|             |                                                    | `pop3`     | `pop.gmail.com:995` (TLS)           |
|             |                                                    | `smtp`     | `smtp.gmail.com:465` (TLS)          |
| `microsoft` | `https://outlook.office.com/IMAP.AccessAsUser.All` | `imap`     | `outlook.office365.com:993` (TLS)   |
|             | `https://outlook.office.com/POP.AccessAsUser.All`  | `pop3`     | `outlook.office365.com:995` (TLS)   |
|             | `https://outlook.office.com/SMTP.Send`             | `smtp`     | `smtp.office365.com:587` (STARTTLS) |

Microsoft issues a token for one resource at a time, so mail needs a Microsoft connection of its own with only Outlook scopes (no Microsoft Graph scope such as `User.Read`). Google's web sign-in is the only method for Gmail scopes (Google refuses them for the code sign-in). The test of such a connection also signs in to its mail servers.

### Scopes and "Extend Permission"

The `scopes` field lists the scopes the connection needs. After the sign-in, Palim compares them with the scopes the provider granted. A missing one makes the connection `missing_scopes`: the list shows which, and **Extend permission** signs in again, asking for the scopes granted before plus the missing ones. Adding a scope to an existing connection works the same way: the tokens stay, the status shows the missing scope until the permission is extended.

## Internal Network

Palim contacts the server of a connection only at public addresses, unless **Allow internal network** (`allowPrivateNetwork`) is on. Turn it on for a server in your own network or on the same machine: `localhost`, `10.x`, `172.16.x`–`172.31.x`, `192.168.x`, and the other private, loopback, and reserved ranges. The types `http`, `oauth2`, and `mcp` have the setting; it is off by default.

- **On save**, an address that is in the internal network is refused with a message that names the IP, until you turn the setting on. A name that does not resolve at that time is saved.
- **On every request**, the address is checked again and the request goes to the checked IP. So a public name that points to an internal address later is refused, too (DNS rebinding).
- It covers only the hosts you entered: the base URL, and for `oauth2` the token and device endpoints. Redirects to other internal hosts stay refused.
- `google`, `microsoft`, and `github` have no such setting; their base URL must be public. `mail` connections are not checked: their hosts may be internal.

Connections from before this setting got it on the first start after the update: on when their address was internal then, otherwise off. If a name did not resolve at that moment, the log has a warning; turn the setting on yourself if the server is internal.

## TLS Certificates

Palim verifies the TLS certificate of every server a connection talks to: it must come from a trusted certificate authority (CA) and match the hostname. There are two ways to reach a server whose certificate fails that check:

- **Trust your own CA (preferred).** Start Palim with the environment variable `NODE_EXTRA_CA_CERTS` set to a PEM file with the CA's certificate. Certificates are still verified, for every connection type. The variable must be in the environment of the process when it starts; a line in the `.env` file that Palim loads itself has no effect. See [Configuration](/reference/configuration/#trusting-your-own-certificate-authority).
- **Allow self-signed certificates** (`allowSelfSigned`, types `http` and `mail`). Turns the check off for this one connection: any certificate is accepted, also an expired one or one for another hostname. Someone who can redirect the traffic can then read the access data, so use it only for a server in your own network. For an `http` connection it covers the origin of the base URL, in the test, in `http-request`, in `curl --connection`, and for MCP servers that use the connection; a redirect to another origin is verified again.

The OAuth2 types and `mcp` have no such switch; use your own CA there.

## Connection Types

### `http` (core)

A web API reached at a base URL.

| Sign-in method | Fields                                                                             | Sent as                                   |
| -------------- | ---------------------------------------------------------------------------------- | ----------------------------------------- |
| `none`         | –                                                                                  | –                                         |
| `bearer`       | `token` (secret)                                                                   | `Authorization: Bearer <token>`           |
| `basic`        | `username`, `password` (secret)                                                    | `Authorization: Basic …`                  |
| `apiKey`       | `placement` (`header` or `query`), `keyName` (default `X-API-Key`), `key` (secret) | Header `<keyName>` or query `?<keyName>=` |

All methods share these fields. Capability: `http`.

| Field             | Description                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------- |
| `baseUrl`         | Address request paths are relative to; must start with `http://` or `https://`                          |
| `allowPrivateNetwork` | The base URL's host may be a private address (default: off); see [Internal network](#internal-network) |
| `allowSelfSigned` | Accept any TLS certificate of the server (default: off); see [TLS certificates](#tls-certificates) |

**Use in `http-request`:** the step's `url` is a path relative to the base URL (an absolute URL on the same origin also works); a URL that leads to another origin fails the step. The connection's headers replace same-named headers of the step, and its query parameter is added. The base URL's own host may be a private address only with `allowPrivateNetwork`, as in the test. Its auth headers (including an API key header) are dropped when a redirect leaves the origin.

**Test:** a `GET` request to the base URL with the access data. `401` and `403` count as refused access data; every other answer means the server is reachable and accepts them. The base URL's own host may be a private address only with `allowPrivateNetwork`; every other private target, e.g. after a redirect, is refused as in `http-request`.

### `mail` (core)

A mail account on any mail server, signed in with a user name and password (or app password). It has an incoming server, an outgoing server, or both; the form adds each with its own button. At least one is needed.

| Field                                  | Description                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `username`                             | User name, usually the e-mail address                                                        |
| `incomingProtocol`                     | `imap` (default) or `pop3`                                                                   |
| `incomingHost`, `incomingPort`         | Incoming server; the port defaults to IMAP 993 / POP3 995 with TLS, 143 / 110 without        |
| `incomingSecurity`                     | `tls` (default), `starttls`, or `none`                                                       |
| `smtpHost`, `smtpPort`                 | Outgoing server; port 587 / 465 / 25 by default                                              |
| `smtpSecurity`                         | `starttls` (default), `tls`, or `none`                                                       |
| `allowSelfSigned`                      | Accept untrusted TLS certificates (local test servers only)                                  |
| `password` (sign-in method `password`) | Secret                                                                                       |

Capabilities: `imap` or `pop3` (by `incomingProtocol`) when `incomingHost` is set, and `smtp` when `smtpHost` is set. The other fields of a server without a host are not stored. For Gmail or Microsoft 365 with OAuth2 use a Google or Microsoft connection (see [Mail over OAuth2](#mail-over-oauth2)).

**Test:** connects to each server, signs in, and logs out. The hosts may be private addresses (whoever may change connections chose them).

### Extension types

Extensions can add connection types with `ctx.connectionTypes.register()`; see [Custom Connection Types](/developers/extensions/connection-types/). When the extension is disabled, its connections stay listed (marked "type not available") but cannot be used or tested.

The [MCP extension](/extensions/mcp/#remote-servers-with-oauth) adds the type `mcp`: a remote MCP server that signs in with OAuth 2.1, with the authorization server discovered from the server and Palim identified as a client automatically (by its client metadata document, or by dynamic client registration).

### Capability `http`

A type with the capability `http` must provide `httpAccess()`: the base URL plus the headers and query parameters that sign in a request. Steps such as `http-request` use only that, so they work with every type that has the capability, not just the core `http` type.

### Capabilities `imap`, `pop3`, `smtp`

A type with a mail capability must provide `mailAccess()`: per capability the server (`host`, `port`, `security`: `tls`, `starttls`, or `none`, `allowSelfSigned`), the `user`, and either a `password` or an OAuth2 `accessToken` (for XOAUTH2). Mail steps (e.g. `imap-fetch` of the imap-fetch extension) use only that, so a mail account, a Google connection, and a Microsoft connection work alike.

## API Endpoints

| Method   | Path                               | Description                                                                                              |
| -------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/connection-types`            | Available connection types (fields as JSON Schema)                                                       |
| `GET`    | `/api/connections`                 | All connections (no secret values) and `vaultAvailable`                                                  |
| `GET`    | `/api/connections/:name`           | One connection                                                                                           |
| `GET`    | `/api/connections/:name/usage`     | `usages` (workflow steps) and `extensionUsages` (`{ extension, label, route? }`) that use the connection |
| `POST`   | `/api/connections`                 | Create (`409` if the name is taken)                                                                      |
| `PUT`    | `/api/connections/:name`           | Change (secret fields absent from `secrets` keep their value; `null` clears)                             |
| `POST`   | `/api/connections/:name/consumers` | Add consumer patterns (`{ patterns }`); ones it already grants are skipped, everything else is kept      |
| `DELETE` | `/api/connections/:name`           | Delete (`409` with `usages` and `extensionUsages` while something uses it, unless `?confirm=true`)       |
| `POST`   | `/api/connections/:name/test`      | Test and store the result                                                                                |

OAuth2 sign-in:

| Method | Path                                         | Description                                                                                                                 |
| ------ | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/connection-oauth/config`               | `{ redirectUri }` to register with providers                                                                                |
| `POST` | `/api/connection-oauth/start`                | `{ name, extend? }`: start the sign-in; answers a consent URL, a device code, or (app only) the result                      |
| `GET`  | `/api/connection-oauth/status?state=`        | Status of a started sign-in (`pending`, `complete`, `error`); polls a device sign-in                                        |
| `POST` | `/api/connection-oauth/complete`             | `{ redirectedUrl }`: finish with the pasted address the provider redirected to                                              |
| `GET`  | `/api/connection-oauth/callback`             | **Public.** The provider's redirect; authorized only by the single-use `state` (expires after 15 min)                       |
| `GET`  | `/api/connection-oauth/client-metadata.json` | **Public.** Palim's OAuth client metadata document (Client ID Metadata Documents); `404` unless `WEB_PUBLIC_URL` is `https` |

Starting and finishing need `secrets:write`. Connections answer `oauth` (grant, `signedIn`, `account`, `grantedScopes`, `missingScopes`, `signedInAt`) for OAuth2 sign-in methods; tokens are never returned.

Write body:

```json
{
  "name": "github-api",
  "type": "http",
  "authMode": "bearer",
  "description": "GitHub REST API",
  "config": { "baseUrl": "https://api.github.com" },
  "secrets": { "token": "ghp_..." },
  "consumers": ["workflow:daily-report"]
}
```

Names use lowercase letters, digits, and dashes, start with a letter, and are at most 64 characters long. They cannot be changed, because workflows refer to them.
