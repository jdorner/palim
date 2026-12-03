# Connections

## Overview

A **connection** is a named, reusable set of access data for an outside service: an HTTP API with a token, a user name and password, an API key, and (in later versions) OAuth accounts and mail accounts. Connections are set up once on the **Connections** page and then referred to by name.

A connection consists of:

| Part            | Example                                | Stored where                           |
| --------------- | -------------------------------------- | -------------------------------------- |
| Name            | `github-api`                           | `connections` table                    |
| Type            | `http`                                 | `connections` table                    |
| Sign-in method  | `bearer`                               | `connections` table                    |
| Plain settings  | `baseUrl: https://api.github.com`      | `connections` table (JSON)             |
| Secret settings | `token: ghp_…`                         | [SecretVault](./secrets.md), encrypted |
| Consumers       | `workflow:daily-report`, `workflow:*`  | `connections` table and the vault ACL  |
| Status          | `untested`, `ok`, `error` + last error | `connections` table                    |

Connections belong to the core, not to an extension. Each connection type declares **capabilities** (e.g. `http`); users of connections (workflow steps, from the next version on) ask for a capability, not for a specific type.

## The Connections Page

The page lists every connection with its type, status, and the time of the last test. Users with the `secrets:write` permission can:

- **Add** a connection: pick a type and sign-in method; the form shows the type's fields. Secret fields are password inputs.
- **Edit** it: the name and type are fixed. Secret fields left empty keep their stored value. Changing the sign-in method removes the secrets of the old method.
- **Test** it: runs the type's test and stores the result as the status. Any change to the sign-in method, plain settings, or secrets resets the status to `untested`.
- **Delete** it, together with its stored secrets.

The edit form also shows **Used by**: the workflow steps whose `connection` field names the connection.

## Permissions

Connections follow the rules of [secrets](./secrets.md):

- Every operator can list and read connections. No secret value is ever returned by the API, only which secret fields are set.
- Creating, changing, testing, and deleting need `secrets:write` (admins by default).
- Using a connection's access data is controlled by its **consumers**, secret-vault consumer patterns such as `workflow:daily-report` or `workflow:*`. A connection without consumers can only be tested on the page. The core's own identity `core:connections` (used by the test) is always allowed.

## Storage

The secret settings are stored in the vault under the scope `connection:<name>`, one row per field, with the connection's consumers (plus `core:connections`) as ACL. These rows are excluded from `{{secret.KEY}}` lookups: a connection's secrets can only be read through the connection, with an ACL check and an audit log entry per field.

Without a vault (no master key), connections without secrets (sign-in method `none`) still work; saving a connection with secret fields answers `503`.

## Connection Types

### `http` (core)

A web API reached at a base URL.

| Sign-in method | Fields                                                                             | Sent as                                   |
| -------------- | ---------------------------------------------------------------------------------- | ----------------------------------------- |
| `none`         | –                                                                                  | –                                         |
| `bearer`       | `token` (secret)                                                                   | `Authorization: Bearer <token>`           |
| `basic`        | `username`, `password` (secret)                                                    | `Authorization: Basic …`                  |
| `apiKey`       | `placement` (`header` or `query`), `keyName` (default `X-API-Key`), `key` (secret) | Header `<keyName>` or query `?<keyName>=` |

All methods share the field `baseUrl` (must start with `http://` or `https://`). Capability: `http`.

**Test:** a `GET` request to the base URL with the access data. `401` and `403` count as refused access data; every other answer means the server is reachable and accepts them. The base URL's own host may be a private address (whoever may change connections chose it); every other private target, e.g. after a redirect, is refused as in `http-request`.

### Extension types

Extensions can add connection types with `ctx.connectionTypes.register()`; see [Custom Connection Types](./writing-extensions.md#custom-connection-types). When the extension is disabled, its connections stay listed (marked "type not available") but cannot be used or tested.

## API Endpoints

| Method   | Path                           | Description                                                                        |
| -------- | ------------------------------ | ---------------------------------------------------------------------------------- |
| `GET`    | `/api/connection-types`        | Available connection types (fields as JSON Schema)                                 |
| `GET`    | `/api/connections`             | All connections (no secret values) and `vaultAvailable`                            |
| `GET`    | `/api/connections/:name`       | One connection                                                                     |
| `GET`    | `/api/connections/:name/usage` | Workflow steps that use the connection                                             |
| `POST`   | `/api/connections`             | Create (`409` if the name is taken)                                                |
| `PUT`    | `/api/connections/:name`       | Change (secret fields absent from `secrets` keep their value; `null` clears)       |
| `DELETE` | `/api/connections/:name`       | Delete (`409` with the using steps while workflows use it, unless `?confirm=true`) |
| `POST`   | `/api/connections/:name/test`  | Test and store the result                                                          |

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
