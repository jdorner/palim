---
title: API Security Model
description: How Palim authenticates users, authorizes requests with roles and permissions, and scopes internal calls made by extensions and skills.
---

## Overview

Palim protects its HTTP API and WebSocket with **local user accounts** and **role-based access control (RBAC)**. Every request to `/api/*` or `/ext/*` must carry a bearer token that belongs to a user. The token decides who is calling, and that user's roles decide what the call may change.

Palim is a tool for developers, so **reading is open**: every signed-in user can see everything except other users' chat conversations and the jobs that process them. Roles only guard writes and management. The exception is **portal accounts**: end users who only answer the tasks assigned to them in the portal, and who can't see anything else (see [Portal accounts](#portal-accounts)).

Extensions, skill scripts and workflows also call the API internally. They never hold a shared master token. Instead, each internal call runs as **the user who started the work**, or as a narrow built-in `system` principal when no user is involved. An extension can't borrow more authority than the person who triggered it.

## Architecture

```text
┌──────────────────────────────────────────────────────────────────────┐
│                           Palim Process                              │
│                                                                      │
│  ┌──────────────────┐        ┌────────────────────────────────────┐  │
│  │  Users & roles   │        │         Elysia Web Server          │  │
│  │  (SQLite)        │        │                                    │  │
│  │                  │◀────▶│  authCheck middleware              │  │
│  │  • accounts      │        │   1. skip public paths             │  │
│  │  • roles →       │        │   2. token → user (401 if none)    │  │
│  │    permissions   │        │   3. route rule table (403)        │  │
│  │  • token hashes  │        │  route handlers                    │  │
│  └──────────────────┘        │   4. chat ownership checks (404)   │  │
│                              └────────────────────────────────────┘  │
│                                               ▲                      │
│  ┌──────────────────────────────────┐         │ Bearer <token of     │
│  │  Jobs (chat, agent, workflows)   │         │ initiating user or   │
│  │  run with the initiator's        │         │ system principal>    │
│  │  identity                        │         │                      │
│  │                                  │         │                      │
│  │  extension ctx.fetch ────────────┼─────────┘                      │
│  │  skill script ctx.fetch          │  confined to /ext/<name>/*     │
│  └──────────────────────────────────┘                                │
└──────────────────────────────────────────────────────────────────────┘
          ▲                                       ▲
          │ Bearer token from login               │ Per-webhook auth
          │                                       │ (HMAC / bearer / none)
┌─────────┴─────────┐                   ┌─────────┴──────────┐
│  Web UI / clients │                   │ External services  │
│  POST /api/auth/  │                   │ POST /ext/webhooks │
│  login            │                   │ /receive/:slug     │
└───────────────────┘                   └────────────────────┘
```

## Users and first boot

On first boot, while the users table is empty, Palim seeds an **admin account** and assigns it everything that previously had no owner (existing chat sessions, file watchers, webhooks).

| Variable              | Purpose                                                                                                        | Default              |
| --------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------- |
| `AUTH_ADMIN_USER`     | Username of the seeded admin                                                                                   | `admin`              |
| `AUTH_ADMIN_PASSWORD` | Password of the seeded admin. When empty, a strong one-time password is generated and printed to the log once. | —                    |
| `AUTH_SESSION_TTL_MS` | How long a login token stays valid without being used                                                          | `604800000` (7 days) |

These only apply to seeding. Once any user exists, changing them has no effect. Manage further accounts on the **Users** page (see [Users and Roles](/guide/users-and-roles/)) or via the [administration API](#user-and-role-administration).

Palim also keeps two built-in accounts. They have no usable password, so nobody can log in as them:

- `system` is the identity of background work that no user started.
- `system:workflows` is the identity of all workflow steps.

See [Internal calls](#internal-calls).

## Authentication

### Login and tokens

- `POST /api/auth/login` exchanges a username and password for an **opaque bearer token** and its expiry.
- Passwords are hashed with **argon2id**.
- Tokens are 32 random bytes. Only their **SHA-256 hash** is stored, so a database leak doesn't expose usable tokens.
- Every request with a login token keeps it valid for another `AUTH_SESSION_TTL_MS` (moved at most once an hour), so it expires only after that long without a request. An open WebSocket or portal event stream alone doesn't extend it, and the tokens Palim mints for [internal calls](#internal-calls) are never extended. The expiry returned by the login is therefore the earliest one.
- A token stops working when it expires, when the user logs out (`POST /api/auth/logout`), when the account is disabled, or when an admin sets a new password for the account. Disabling an account or setting its password revokes all its tokens immediately; an admin who sets their own password keeps the session they did it from.
- `GET /api/auth/me` returns the current user and their serialized permissions, which the web UI uses to hide actions the user can't perform. Operator accounts also get the version and commit of the server; portal accounts don't.

The web UI keeps the token in `localStorage`, so every tab on the same origin shares one login, and sends it as `Authorization: Bearer <token>`. The token stays in the browser until it expires or the user logs out, even across browser restarts. Logging out in one tab logs out the others too.

### WebSocket

WebSocket connections pass the token in the `Sec-WebSocket-Protocol` header, using the `auth-<token>` subprotocol convention. A connection without a valid token is closed with code `4001`. Portal accounts can't use the WebSocket: their connections are closed with code `4003`, including open connections of an account that is switched to the portal kind.

Job, workflow, trigger and extension events go to every connected user, with one exception: **chat jobs** (jobs routed to a chat) are visible only to the user who started the chat, admins included. Their `job_added`, `job_updated`, `job_log` and `job_removed` events and their entries in `initial_state` snapshots are filtered per connection. A chat job with no recorded initiator is shown to no one.

Chat streams (`chat_event`, `push_message`) go only to the chat's owner, keyed by chat ID. Admins don't receive other users' streams either; they can read conversations through the sessions API. The first job to name a chat ID claims it, so later jobs can't take over another user's stream. A chat with no recorded owner is delivered to no one.

### Public endpoints

These endpoints need no token:

| Endpoint                                            | Reason                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /health`                                       | Health checks                                                                         |
| `POST /api/auth/login`                              | Login                                                                                 |
| `POST /ext/webhooks/receive/:slug`                  | External webhook delivery, authenticated per webhook (see below)                      |
| `GET /ext/webhooks/status/:token`                   | Answer of a webhook call, protected by a random token (see below)                     |
| Extension routes registered with `{ public: true }` | Browser or machine callbacks (e.g. OAuth redirects) that verify the caller themselves |
| Static files (`/`, `/assets/...`)                   | Frontend bundle                                                                       |

An extension makes a route public by passing `{ public: true }` to `ctx.routes.register`. Only that method and path pattern are exempt. The handler must authenticate the caller itself, for example with a webhook signature or a one-time OAuth `state` nonce. Requests to a disabled extension are still rejected.

Everything else under `/api/` and `/ext/` returns `401` without a valid token. If the auth service fails to start, those routes return `503` rather than letting requests through.

## Rate limiting and brute-force protection

### Login throttling

Failed logins are counted per client IP and, separately, per username (case-insensitive). The first 5 failures are free. Each further failure locks that key for an exponentially growing delay: 1 s, 2 s, 4 s and so on, up to 15 minutes. A successful login clears both counters, and a key with no failure for an hour is forgotten.

While a key is locked, `POST /api/auth/login` answers `429` with a `Retry-After` header without checking the password, so the correct password doesn't get through during a lockout either. Counting per username stops a distributed attack on one account; counting per IP stops one address from trying many usernames.

The counters are kept in memory and reset when Palim restarts.

### Request rate limits

All `/api/`, `/ext/` and `/ws` requests are rate limited per minute:

| Caller                                                                                              | Bucket        | Limit |
| --------------------------------------------------------------------------------------------------- | ------------- | ----- |
| Valid bearer token                                                                                  | Per token     | 1000  |
| Webhook calls and their status addresses                                                            | Per client IP | 60 refused requests; accepted ones are not limited |
| MCP server (`/ext/mcp-server/mcp`)                                                                  | Per client IP | 60 requests with a missing or wrong token; those with the right token are not limited |
| Everyone else (login, other public extension routes, WebSocket upgrades, invalid tokens)            | Per client IP | 60    |

Buckets are per token rather than per user, so a user's browser session and the internal token their agent jobs run with (see [Internal calls](#internal-calls)) are counted separately. A runaway agent loop gets `429` responses without slowing down the user's web UI. These request limits (not the login throttle) are disabled when `NODE_ENV=development`.

For webhooks, every refused request counts: a wrong token or signature, an unknown or disabled webhook, a body that is too large, an unknown status address. After 60 of them within a minute, the address gets `429` with a `Retry-After` header until the minute is over, also for calls with the right secret. Otherwise guessing could go on until one attempt succeeds. How many valid calls Palim can process is up to the server and the workflows.

The [MCP server](/extensions/mcp-server/) works the same way, but counts only requests with a missing or wrong token. Other refusals, such as a missing run-as user, don't count. Its tools call the workflow API with a token of the run-as user, so all MCP clients together share that token's 1000 requests per minute.

### Size limits

The server refuses request bodies over 64 MB with `413` (`MAX_REQUEST_BODY_BYTES` in `src/config.ts`; Bun's own default is 128 MB). That leaves room for the largest legitimate body, a portal upload of up to 50 MB. A password may be at most 1024 characters (`PASSWORD_MAX_LENGTH` in `shared/auth.ts`); a longer one is refused before it is hashed, so the unauthenticated login cannot be used to make argon2 hash huge inputs.

### Reverse proxies

Behind a reverse proxy, every request arrives from the proxy's address. Without further configuration, all clients would share one per-IP bucket and one login-throttle counter. List your proxies in `TRUSTED_PROXIES` (comma-separated IPs or CIDR ranges):

```ini
TRUSTED_PROXIES=127.0.0.1,::1,172.16.0.0/12
```

When a request comes from a trusted proxy, Palim reads `X-Forwarded-For` from right to left and uses the first address that isn't itself a trusted proxy. Entries further left were supplied by the client and are ignored, so a forged header can't pick an arbitrary address. Requests from any other address use the TCP peer address, and the header is ignored.

Only list proxies that put the address of the connection they received as the last `X-Forwarded-For` entry. nginx does this with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, and Caddy and Traefik do it by default. A proxy that passes the client's header through unchanged would let clients choose their own address.

### Security headers

Every response carries a Content Security Policy (`src/web/securityHeaders.ts`). The session token is kept in `localStorage`, so any script that runs on Palim's origin could take over the account. The policy is a second line of defense in case markup ever gets injected:

- `script-src 'self'`: no inline scripts and no scripts from other hosts. The early theme switch is a file (`theme.js`) for this reason.
- `img-src 'self' data: blob:`, `font-src 'self'`, `connect-src 'self'`: a page can't load images, fonts or data from other hosts, so injected markup (a markdown image in agent output, for example) can't send data out.
- `frame-ancestors 'none'` (and `X-Frame-Options: DENY`): Palim can't be framed by another site (clickjacking). `frame-src 'none'` and `object-src 'none'`: it embeds nothing itself.
- `style-src 'unsafe-inline'` is allowed, because Svelte style directives, code highlighting and Mermaid diagrams use inline styles.

Responses also carry `X-Content-Type-Options: nosniff` and `Referrer-Policy: same-origin`. Over HTTPS, they add `Strict-Transport-Security: max-age=31536000` (without `includeSubDomains`). Behind a proxy that terminates TLS, Palim sends HSTS only when a [trusted proxy](#reverse-proxies) reports `X-Forwarded-Proto: https`.

A route that returns a `Response` with its own `Content-Security-Policy` header keeps that header. An extension page that needs a different policy sets it there.

## Authorization

### Roles and permissions

Every signed-in user may read everything without any permission: workflow definitions and runs, jobs and their logs, triggers, secret metadata and audit logs, variables, models, extensions, data tables, and the files in the agent's work directory (`GET /api/files`, which the file card in chat uses; the agent, which any user can ask, reads them anyway). There are three exceptions:

- **Chat sessions** are private to their owner.
- **Chat jobs** are private to the user who started them, admins included. They are left out of the job feed (see [WebSocket](#websocket)), and the per-job routes (`GET /api/jobs/:id/logs`, `POST /api/jobs/:id/cancel`, `POST /api/jobs/:id/retry`, `DELETE /api/jobs/:id`) answer `404` to anyone else. Bulk cleanup (`POST /api/queues/clean`) still removes finished jobs of every user by state. The owner can cancel their own chat job with `chat:write` alone (the stop button in chat); every other job action needs `jobs:write`.
- **Users and roles** are listed only for holders of `users:manage`. Holders of `workflows:manage` get a reduced list for choosing assignees (`GET /ext/workflows/meta/assignees`): username, display name, and roles of enabled users, and whether they can answer tasks or start portal workflows.

Secret values are never returned by the API, so open reads don't expose them.

Writes need a permission. Permissions are `<domain>:<action>` strings. A role is a named set of permissions, and a user's effective permissions are the union of their roles.

| Permission         | Grants                                                                                                                                                                           |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `chat:write`       | Create chat sessions; send messages in, clear or delete your own sessions; cancel your own chat jobs (stop a reply)                                                                                                     |
| `workflows:write`  | Start workflow runs and cancel, signal or delete any run                                                                                                                         |
| `workflows:manage` | Create, edit, approve, test and delete workflow definitions, and switch their automatic starts. An approved workflow does what its steps say for everyone who starts it, so this is admin-level |
| `jobs:write`       | Cancel, retry, delete and clean jobs                                                                                                                                             |
| `triggers:write`   | Create, edit and delete any schedule, file watcher or webhook                                                                                                                    |
| `secrets:write`    | Manage secrets                                                                                                                                                                   |
| `variables:write`  | Manage global variables                                                                                                                                                          |
| `models:write`     | Change the selected model                                                                                                                                                        |
| `extensions:write` | Enable, disable and configure extensions                                                                                                                                         |
| `datatables:write` | Create, edit, import and delete data tables and their rows                                                                                                                       |
| `users:manage`     | Manage users, roles and role permissions                                                                                                                                         |
| `hitl:respond`     | See and answer the human tasks assigned to you, directly or through one of your roles                                                                                            |
| `hitl:manage`      | See and answer all human tasks, cancel and reassign them                                                                                                                         |
| `portal:start`     | Start the workflows offered to you in the portal (workflows with a `portal` trigger, optionally limited to roles)                                                                |

Five roles are built in:

| Role          | Permissions                                                                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`       | Everything (superuser)                                                                                                                                                                                |
| `user`        | `chat:write`, `workflows:write`, `jobs:write`, `triggers:write`, `datatables:write`, `hitl:respond`. No workflow definition edits, secrets, variables, models, extension settings or user management. |
| `portal-user` | `hitl:respond` only. Meant for portal accounts.                                                                                                                                                       |
| `system`      | Reserved for the built-in `system` account: `chat:write` only. Never `users:manage` or `secrets:write`.                                                                                               |
| `system:workflows` | Reserved for the built-in `system:workflows` account: `chat:write`, `workflows:write`, `triggers:write`, `extensions:write`, `datatables:write`. Never `workflows:manage`, `users:manage` or `secrets:write`. |

Built-in role permissions are defined in code and re-applied on every boot, so they can't be edited. Create custom roles for other combinations.

### How a request is checked

1. **Authentication**: the token must resolve to an enabled user (otherwise `401`).
2. **Route rules**: a central table (`src/web/authorize.ts`) maps write routes to required permissions, for example user and role administration, secret and variable writes, job control, model selection, and extension settings (otherwise `403`). `GET` and `HEAD` requests are allowed unless a rule says otherwise (user and role administration, the assignee list for workflows, and the portal API do). All writes fail closed. A few `/api` writes need no permission because callers act only on their own account or sessions: signing out, changing their own language, chatting, and renaming or truncating or deleting their own sessions (step 4 checks ownership). Any other `/api` write not in the table is admin-only. For extension writes (`/ext/*`), each first-party route is listed explicitly (for example, MCP server changes need `extensions:write`, workflow definition edits need `workflows:manage`, data table writes need `datatables:write`), and any `/ext/*` write not in the table needs `extensions:write`, which only admins have by default. A write route meant for regular users has to be added to the table; a test fails for any `/api` write route that is neither in the table nor a self-service write. Paths are matched without trailing slashes, so `POST /api/queues/clean/` is checked like `POST /api/queues/clean`.
3. **Sign-in only**: saving, approving, discarding, restoring and deleting a workflow definition and switching its automatic starts also need a token from a sign-in, and so does answering, cancelling or reassigning a human task. The internal tokens of agent jobs and workflow steps get `403`, whatever their user may do. So the agent can write a workflow file, but it can't [approve](/reference/workflows/definitions/#approval) it, and it can't answer the task that asks a person for a decision.
4. **Chat ownership**: chat sessions belong to the user who created them. Non-admins can read and post only in their own sessions. A non-owner gets `404`, so the response doesn't reveal that the session exists.

### Portal accounts

Every account has a **kind**: `operator` (the default) uses the Palim web interface and API as described above. `portal` is for end users who only use the portal to answer the human tasks assigned to them. Set the kind when creating a user, or change it later, on the **Users** page (`kind` on `/api/users`).

A portal account is fenced in at the authentication layer, whatever its roles grant:

- It may only call `/api/auth/*`, `/api/portal/*` and `/api/i18n/*`. Every other `/api/` and `/ext/` request answers `403`, reads included.
- It gets none of the open reads that operator accounts have.
- It can't open the WebSocket (`4003`); the portal has its own event stream, `GET /api/portal/events`.
- It may only hold roles whose permissions are all portal-safe (`hitl:*`, `portal:start`; for example the built-in `portal-user` role), never `admin`. Assigning such a role, switching an account with other roles to the portal kind, or adding other permissions to a role that a portal account holds is refused with `409`.

If a portal account signs in to the Palim web interface, it only sees a notice to use the portal, with a link when `PORTAL_PUBLIC_URL` is set.

The portal API itself needs `hitl:respond` for everything (reads included) and `hitl:manage` to cancel or reassign tasks, except the workflow launcher and submission routes (`/api/portal/workflows*`, `/api/portal/submissions*`), which need `portal:start`, and the event stream, for which either is enough. Everyone, admins included, gets only their own submissions, without step names, failure reasons, or reviewers; any other answers `404`. A run started from the portal executes as the operator who last saved the workflow in the editor (recorded in the database, not in the workflow file), never as the portal account. Which tasks a caller sees is decided per task: tasks assigned to them directly or through one of their roles, tasks they answered, and with `hitl:manage` all tasks. A task the caller can't see answers `404`, like a missing one. The event stream only delivers changes of tasks the caller can see and of their own submissions, and re-checks the caller's token on every event.

### Portal API

The [portal](/guide/portal/) uses these routes; a portal account can call nothing else besides `/api/auth/*` and `/api/i18n/*`.

An upload belongs to the account, the workflow or task, and the form field it was made for. Someone else's upload ID is refused like a missing one, and an upload needs the same access as the workflow or task itself (`404` otherwise).

| Method  | Path                                | Purpose                                                                                                                                                 |
| ------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`   | `/api/portal/tasks`                 | Tasks visible to you (`scope=mine\|completed\|all`, `status`, `limit`, `cursor`)                                                                        |
| `GET`   | `/api/portal/tasks/counts`          | Open and due-soon counts                                                                                                                                |
| `GET`   | `/api/portal/tasks/:id`             | Task with history (`404` when not visible to you)                                                                                                       |
| `GET`   | `/api/portal/tasks/:id/files/:fileId` | A file the task's [layout](/reference/workflows/forms/#files-in-the-layout) shows (`download=1` for an attachment). Only files recorded with the task; `404` when the task is not visible or the file is gone, `409` when its content changed since the task was created. Served with a sandboxing CSP and `nosniff` |
| `POST`  | `/api/portal/tasks/:id/complete`    | Answer: `outcome`, `data`, `comment`, `version` (`409` already answered or changed, `422` invalid answer, with [error codes](/reference/workflows/forms/#error-codes)) |
| `POST`  | `/api/portal/tasks/:id/cancel`      | Cancel (`hitl:manage`)                                                                                                                                  |
| `PATCH` | `/api/portal/tasks/:id/assignees`   | Reassign (`hitl:manage`)                                                                                                                                |
| `GET`   | `/api/portal/events`                | Server-sent events: `ready`, `task_created`, `task_updated`, `task_removed`, `submission_changed`                                                                             |
| `GET`, `PUT` | `/api/portal/notifications` | How you are notified about tasks: your `channel` (`null` for automatic, `off` for none), your e-mail address, and the channels that are set up. `PUT` takes `{ "channel": ... }` |
| `POST`  | `/api/portal/notifications/test` | Send yourself a test (`409` no channel reaches you, `429` within 30 seconds of the last one, `502` it could not be sent) |
| `GET`   | `/api/portal/workflows`             | Workflows you may start (`portal:start`)                                                                                                                |
| `POST`  | `/api/portal/workflows/:name/start` | Start one: JSON with `data`, `formHash` (from the list), and `clientKey` (your own key for this submission, 8 to 64 characters; repeating it returns the submission already made). Answers `{ runId, submissionId }`. `422` invalid data, `409` with `code: "formChanged"` when the form changed |
| `GET`   | `/api/portal/submissions`           | What you started, newest first, with its status (`limit`, `cursor`; `portal:start`) |
| `GET`   | `/api/portal/submissions/:id`       | One of them with its messages and the tasks waiting for you |
| `GET`   | `/api/portal/submissions/:id/files/:fileId` | A file of a message (`download=1` for an attachment); `404` when it is gone, `409` when its content changed since the message was sent |
| `POST`  | `/api/portal/workflows/:name/uploads`, `/api/portal/tasks/:id/uploads` | Upload one file for a [file field](/reference/workflows/forms/#files): multipart `field` and `file`. Answers `{ id, name, mimeType, size }`; put `{ "id": "…" }` into `data`. `413` too large, `415` type not accepted, `429` too many files waiting |
| `DELETE` | `/api/portal/workflows/:name/uploads/:uploadId`, `/api/portal/tasks/:id/uploads/:uploadId` | Discard a file you have not sent yet |

All routes need a bearer token from `POST /api/auth/login`. The event stream also takes it in the `Authorization` header, so read it with a streaming `fetch` rather than `EventSource`.

### Who a workflow run acts as

Every workflow step acts as the built-in `system:workflows` account, whoever or whatever started the run. What a run may do is therefore decided by the approved definition, not by the permissions of the person, schedule, webhook, file watcher or portal user that starts it:

- **Approving** needs `workflows:manage` and a signed-in user. Agents and workflow steps cannot approve.
- **Starting** needs `workflows:write` and always runs the approved version. Only callers with `workflows:manage` may start a [test run](/reference/workflows/definitions/#test-runs) of a version nobody approved. Workflow steps don't have that permission.
- **Secrets and connections** are granted to the workflow by its name, not to a user.
- **Results** are visible to the user who started the run and to admins. Runs started by a trigger or from the portal have no such user, so only admins see their results.

Triggers record who created or last edited them. That is information only; it gives a run no permissions.

## User and role administration

All of these endpoints require `users:manage`, for reads as well as writes. Password hashes are never returned.

| Endpoint                         | Purpose                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /api/users`                 | List users with their role names                                                                       |
| `POST /api/users`                | Create a user (`username` 1–64 chars, unique; `password` ≥ 8 chars; optional `displayName`, `roleIds`) |
| `PATCH /api/users/:id`           | Change `displayName`, `roleIds`, `kind`, `locale`, `disabled` or `password`                            |
| `DELETE /api/users/:id`          | Delete a user and their chat sessions                                                                  |
| `GET /api/roles`                 | List roles with permissions and user counts, plus the permission catalog                               |
| `POST /api/roles`                | Create a custom role (`name` matching `^[a-z][a-z0-9_-]*$`, optional `description`, `permissions`)     |
| `PATCH /api/roles/:id`           | Change a custom role's description                                                                     |
| `PUT /api/roles/:id/permissions` | Replace a custom role's permission set                                                                 |
| `DELETE /api/roles/:id`          | Delete an unassigned custom role                                                                       |

Unknown permission strings are rejected with `400`. Role names are fixed once created.

### Account lifecycle

- **Role changes** apply to the user's next request. Open WebSocket connections are revalidated when a user's roles or status, or a role's permissions, change.
- **Password change** (`PATCH` with `password`) sets a new hash and signs the user out everywhere. An admin changing their own password stays signed in in the current session.
- **Disabling** revokes all of the user's tokens immediately. Their data stays in place.
- **Deleting** removes the account and all chat sessions it owns. It is refused (`409`) while an extension acts as the user, such as the MCP server's **Run as user**. Schedules, file watchers, webhooks, workflow runs and job history are kept and go on working.

Queued chat and agent jobs of a user who is later disabled or deleted don't fall back to another identity. They are refused, because no token can be minted for the user. Workflow runs the user started continue, because their steps don't act as the user. See [Internal calls](#internal-calls).

### Admin safety rules

User administration refuses changes that would lock everyone out (`409 Conflict`):

- At least one **enabled** user must always hold the `admin` role, so the last enabled admin can't be disabled, deleted or stripped of the `admin` role.
- You can't disable or delete your own account, or remove your own `admin` role. Another admin has to do it.
- The `system` account can't be modified or deleted, and the `system` role can't be assigned to anyone.
- Built-in roles can't be edited or deleted. Their permissions and descriptions are re-applied from code on every boot.
- A custom role can only be deleted once no user holds it, so deleting a role never silently removes someone's access.
- Portal accounts can only hold portal-safe roles (see [Portal accounts](#portal-accounts)), so an admin can't be turned into a portal account.

If admin access is lost anyway (for example a forgotten password), run the break-glass command on the host:

```bash
bun run reset-admin [username]   # defaults to AUTH_ADMIN_USER
```

It re-enables the account (creating it if missing), makes it an operator account, adds the `admin` role, sets a new random password and prints it once, and revokes the account's existing tokens.

## Internal calls

Extensions (`ctx.fetch`) and skill scripts (`SkillScriptContext.fetch`) get a fetch wrapper instead of a token. For each request, the wrapper does the following:

- **Local server URLs** get an `Authorization` header with the **identity of the current job**. That is the user who started the chat or agent job. Workflow steps get a short-lived token of the built-in `system:workflows` account.
- **Confinement**: local requests are limited to the extension's own routes (`/ext/<name>/*`). Anything else returns a `403` without reaching the network, so an extension can't call admin or secret endpoints on the user's behalf.
- **External URLs** pass through unchanged and never carry a token.

A chat or agent job that records an initiating user always runs as that user. If no token can be minted for them because the account has been disabled or deleted, the job is refused rather than running as `system`. A workflow started from another workflow records the same starter, who then sees the results of both.

When no user is involved (boot-time or other genuinely background work), calls run as the `system` account. Its tokens are short-lived and renewed automatically.

In short, extension and skill code never sees a raw token, can't widen its reach beyond its own routes, and can't do more than the user of the chat or agent job, or in a workflow step, than the `system:workflows` account.

## Outbound requests to agent-chosen targets

The agent picks the URLs for `web fetch` and `curl`, and it can write workflows, so it also controls the URL of an `http-request` step. Both go through `safeFetch` (exported from `@ext/sdk`), which keeps them off the local network:

- **Private targets are refused**: loopback, RFC 1918, link-local (including the `169.254.169.254` cloud metadata address), CGNAT, multicast and reserved ranges, for IPv4 and IPv6, including IPv4 embedded in IPv6 (`::ffff:127.0.0.1`, NAT64, 6to4). A name is refused when any of its addresses is private.
- **Every redirect hop is checked again**, at most 10 redirects are followed, and `Authorization` and `Cookie` headers are dropped when a redirect leaves the origin.
- **No DNS rebinding**: the request connects to the address that passed the check. TLS still verifies the certificate against the hostname, unless the request uses a connection that [allows self-signed certificates](/reference/connections/#tls-certificates).
- **Bounded**: the response body is read as a stream and capped (5 MiB for `web`/`curl`, 10 MiB for `http-request`, where a larger body fails the step), and one timeout covers the whole exchange. A failing `http-request` keeps only the first 2,000 characters of the error body in the failure reason.

An administrator allows intentional internal targets (a local LLM endpoint, an intranet API) with the `allowHosts` setting of the `web-fetch` and `core-wf-steps` extensions: hostnames, domain suffixes (`.corp.example`), IPs or CIDR ranges. The setting is stored in the database, so the sandbox can't change it.

Addresses an administrator enters get the same checks. A [connection](/reference/connections/#internal-network) or an [MCP server](/extensions/mcp/#server-configuration) reaches an internal address only with its setting **Allow internal network**, and every request goes to the checked IP. The MCP client streams its responses, so it uses `guardedFetch` instead of `safeFetch`; it follows redirects only within the server's origin.

## Webhook endpoint security

Webhook receive endpoints are public but authenticate **per webhook**, independent of user accounts:

- `hmac-sha256`: signature validation (for example GitHub-style `X-Hub-Signature-256`)
- `bearer`: static token in a configurable header
- `none`: no authentication (only for trusted internal sources)

Signatures and tokens are compared in constant time. Each webhook's secret is stored in the database, not in environment variables.

A caller whose workflow did not answer in time gets a status address with a random 256-bit token. It shows only whether the workflow is still running, or the answer meant for the caller, never details of the run. The database holds a hash of the token. Answers are sent with `Content-Security-Policy: sandbox` and cannot set cookies, because they can contain outside data and come from the same origin as the Palim UI.

## Secrets

Boot-time configuration lives in `.env`. When a `.env.keys` file is present, dotenvx decrypts an encrypted `.env` at startup; otherwise values are read as plaintext.

| File           | Contents                                          | Committed              |
| -------------- | ------------------------------------------------- | ---------------------- |
| `.env.example` | Template with all variables documented            | ✅                     |
| `.env`         | Configuration (encrypted when `.env.keys` exists) | ✅ only when encrypted |
| `.env.keys`    | Private decryption keys                           | ❌ (gitignored)        |

Extension and workflow secrets are stored in the SecretVault (SQLite, AES-256-GCM) with per-secret consumer ACLs and an audit log. Any signed-in user can read secret metadata; changing secrets requires `secrets:write`. The agent sandbox has no direct access to either. See [Secrets](/reference/secrets/) for details.

## Threat model summary

| Threat                                               | Mitigation                                                                                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Unauthenticated API access                           | Bearer token required on all `/api/` and `/ext/` routes; fails closed if auth is unavailable                                          |
| Password guessing                                    | Login lockouts per IP and per username with exponential back-off                                                                      |
| Request floods and runaway agent loops               | Per-token and per-IP rate limits; forged `X-Forwarded-For` ignored unless sent by a trusted proxy                                     |
| Stolen database                                      | Only token hashes and argon2id password hashes are stored                                                                             |
| A user exceeding their role                          | Central route rule table for all writes                                                                                               |
| Seeing other users' conversations                    | Ownership checks on chat sessions and chat jobs; WebSocket chat-stream and chat-job events delivered only to the owner                |
| Changing what an approved workflow does              | Runs use the approved version; approving needs `workflows:manage` and a signed-in user, never an agent                                 |
| Extension or skill acting as a "confused deputy"     | Internal fetch runs as the initiating user (workflow steps: `system:workflows`) and is confined to the extension's own routes |
| Token leakage to external services                   | Token injected only for local-origin URLs                                                                                             |
| Agent reaching internal services (SSRF)              | `web`, `curl` and `http-request` refuse private addresses on every redirect hop, pinned to the checked IP; admin-managed allowlist    |
| Script injected into the UI (XSS)                    | Content Security Policy without inline or foreign scripts; no framing by other sites                                                  |
| Background work with excess privilege                | Dedicated `system` principal without user-management or secret-write permissions                                                      |
| Admin lockout                                        | Last-admin and self-lockout rules; `bun run reset-admin` for recovery                                                                 |
| Disabled or departed users                           | Disabling revokes all tokens immediately; their pending jobs and workflow steps are refused instead of running under another identity |
| Webhook forgery                                      | Per-webhook HMAC or bearer validation, constant-time comparison                                                                       |
| Secret file compromise                               | Optional dotenvx encryption of `.env`; SecretVault encryption at rest                                                                 |
| Unauthorized secret reads by extensions              | Per-secret ACL and audit log                                                                                                          |
| Agent reading or leaking API tokens                  | `curl --connection` signs in requests on the host, only toward the connection's base URL; opened per connection by consumer `agent:*` |
| End users seeing operational data                    | Portal accounts are fenced to the portal API, get no open reads, no WebSocket, and only portal-safe roles (`hitl:*`, `portal:start`)  |
