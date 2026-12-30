---
title: ExtensionContext API
description: The scoped context passed to every extension - tools, routes, queues, events, messaging, workflows, agent execution, config, secrets, skills, step types, status warnings, and privileged internals.
sidebar:
  label: ExtensionContext API
  order: 2
---

Every extension receives a scoped `ExtensionContext` during `initialize()`. The API is organized into namespaces for discoverability.

## Top-Level Properties

| Property                     | Type                | Description                                                                                                                                 |
| ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.log`                    | `Logger`            | Pre-scoped logger (`ext:{name}`)                                                                                                            |
| `ctx.paths.work`             | `string`            | Absolute path to the agent's work directory                                                                                                 |
| `ctx.paths.data`             | `string`            | Absolute path to the data directory (databases, generated content)                                                                          |
| `ctx.paths.extensions`       | `string`            | Absolute path to the extensions directory                                                                                                   |
| `ctx.db`                     | `BunSQLiteDatabase` | Shared Drizzle database instance                                                                                                            |
| `ctx.fetch`                  | `typeof fetch`      | Identity-bound fetch - authenticates internal calls as the job's identity, confined to this extension's routes; external URLs pass through |
| `ctx.urls.origin`            | `string`            | Server origin (e.g. `http://localhost:3000`), for server-side requests                                                                      |
| `ctx.urls.base`              | `string`            | This extension's route base, `<origin>/ext/<name>`                                                                                          |
| `ctx.urls.public`            | `string`            | Base URL users open the UI at (`WEB_PUBLIC_URL`, else the origin), for links in notifications                                               |
| `ctx.sessions`               | `SessionStorePort`  | Shared session store for conversation persistence                                                                                           |
| `ctx.ui.emit(type, payload)` | function            | Broadcast a public extension UI event to connected page instances                                                                           |

Use `ctx.fetch` instead of the global `fetch()` when calling your extension's own routes. It adds authentication for you and runs as the user who started the current chat or agent job. Workflow steps run as the built-in `system:workflows` account, whoever started the run. Background work with no user runs as the built-in `system` account. Your code never sees a token.

For local server URLs, `ctx.fetch` only reaches this extension's own routes (`/ext/<name>/*`). Requests to any other local path, such as another extension's routes or `/api/secrets`, return `403` without leaving the process. External URLs pass through unchanged and never carry a token.

```typescript
async initialize(ctx) {
  // Call this extension's own route (ctx.urls.base = <origin>/ext/<name>)
  const res = await ctx.fetch(`${ctx.urls.base}/items`);
  const items = res.ok ? await res.json() : [];

  // Other local routes are refused (403) - use a declared dependency instead
  const denied = await ctx.fetch(`${ctx.urls.origin}/ext/webhooks`);

  // External URLs pass through without modification
  const external = await ctx.fetch("https://api.example.com/data");
}
```

To work with other parts of Palim, use the context namespaces instead of HTTP calls, for example `ctx.workflows.dispatch()`, `ctx.messaging` or `ctx.events`. See the [API Security Model](/reference/api-security-model/#internal-calls) for the full rules.

## Tools (`ctx.tools`)

| Method                     | Description                                       |
| -------------------------- | ------------------------------------------------- |
| `ctx.tools.register(tool)` | Register an agent tool (unique name required)     |
| `ctx.tools.names()`        | Get all registered tool names (core + extensions) |

See [Tools, Sub-Agents & Data](/developers/extensions/tools-and-data/) for a full example.

## Routes (`ctx.routes`)

| Method                                       | Description                                           |
| -------------------------------------------- | ----------------------------------------------------- |
| `ctx.routes.register(method, path, handler, options?)` | Register an HTTP route (auto-prefixed `/ext/{name}/`). `options.parse` selects body parsing; `options.public: true` skips token auth for self-authenticating callbacks (webhooks, OAuth redirects); `options.rateLimit: false` exempts a public route from the limit of 60 requests per minute and IP, and only suits a route that limits refused callers itself |

### Route Naming Convention

Routes are auto-prefixed with `/ext/{extensionName}/`, so extensions only register the suffix. Use standard REST conventions with the extension name acting as the resource noun:

```text
GET    /ext/{name}           -> list all resources
POST   /ext/{name}           -> create a resource
GET    /ext/{name}/:id       -> get one resource
PUT    /ext/{name}/:id       -> update a resource
PATCH  /ext/{name}/:id       -> partially update a resource
DELETE /ext/{name}/:id       -> delete a resource
```

For extensions managing multiple resource types or needing sub-resources, nest them directly:

```text
GET    /ext/mcp/servers              -> list servers
POST   /ext/mcp/servers/:name/sync   -> trigger a sync
GET    /ext/scheduler/schedules      -> list schedules
POST   /ext/scheduler/schedules      -> create a schedule
```

Avoid unnecessary prefixes like `/admin/` - all extension routes are already behind auth.

## Request Identity (`ctx.auth`)

| Method                              | Description                                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ctx.auth.requestUserId(request)`   | Id of the user who made the request, or `undefined` when it is unauthenticated (a `public: true` route, or auth disabled)  |
| `ctx.auth.requestUsername(request)` | Username of that user, for messages that name them (e.g. "Cancelled by alice"); record ownership with the id               |
| `ctx.auth.requestIsAdmin(request)`  | Whether that user holds the built-in `admin` role, for data only its owner or an admin may see; false when unauthenticated |
| `ctx.auth.requestHasPermission(request, permission)` | Whether that user holds a permission (e.g. `workflows:manage`), for a route that does more for some callers than its route rule requires; false when unauthenticated |

Use it in a route handler to record who created or changed something:

```typescript
ctx.routes.register("POST", "/items", async (reqCtx) => {
  const createdByUserId = ctx.auth.requestUserId(reqCtx.request) ?? null;
  // ...store createdByUserId with the new item
});
```

## Queues (`ctx.queues`)

| Method                                      | Description                                          |
| ------------------------------------------- | ---------------------------------------------------- |
| `ctx.queues.create(name, processor, opts?)` | Create a managed job queue (auto-prefixed `{name}:`) |
| `ctx.queues.names()`                        | Get all registered queue names (core + extension)    |
| `ctx.queues.onEvent(queueName, event, cb)`  | Subscribe to events on any queue                     |
| `ctx.queues.offEvent(queueName, event, cb)` | Unsubscribe from queue events                        |
| `ctx.queues.getJobLogs(queueName, jobId)`   | Read log entries from a job                          |
| `ctx.queues.getFlowProducer()`              | Get the shared FlowProducer for job chains           |

## Events (`ctx.events`)

| Method                          | Description                                                     |
| ------------------------------- | --------------------------------------------------------------- |
| `ctx.events.on(type, callback)` | Subscribe to agent lifecycle or domain events on the shared bus |
| `ctx.events.emit(event)`        | Emit a domain event on the shared bus                           |

## Messaging (`ctx.messaging`)

| Method                             | Description                                      |
| ---------------------------------- | ------------------------------------------------ |
| `ctx.messaging.broadcast(message)` | Push a WebSocket message to all frontend clients |

## Workflows (`ctx.workflows`)

| Method                                   | Description                                                       |
| ---------------------------------------- | ----------------------------------------------------------------- |
| `ctx.workflows.dispatch(name, payload?)` | Trigger a named workflow run and return the run ID + step job IDs |
| `ctx.workflows.names()`                  | List the names of all currently loaded workflow definitions       |

Dispatch a workflow programmatically without HTTP self-calls. The method looks up the workflow definition by name, validates it is enabled, creates a run with the provided payload as trigger data, and broadcasts a `workflow_started` WebSocket event.

`ctx.workflows.names()` returns the names of all loaded workflow definitions from the live in-memory store, so it stays current across hot-reloads. It returns an empty array if the workflows extension has not initialized yet. This is handy for populating editor dropdowns (via a dynamic item provider) or validating workflow references. The `core-wf-steps` `start-workflow` step uses it for both.

```typescript
async initialize(ctx) {
  ctx.routes.register("POST", "/process", async (reqCtx) => {
    const body = reqCtx.body as { filePath: string };

    const result = await ctx.workflows.dispatch("invoice-process", {
      filePath: body.filePath,
      project: "default",
    });

    return Response.json({
      workflowRunId: result.workflowRunId,
      jobIds: result.jobIds,
    });
  });
}
```

**Error cases:**

| Condition                                              | Error message                         |
| ------------------------------------------------------ | ------------------------------------- |
| Workflow name not found in loaded definitions          | `Workflow not found: <name>`          |
| Workflow has no approved version                       | `Workflow is not approved: <name>`    |
| Its automatic starts are off                           | `Automatic starts are off for workflow: <name>` |
| Called before the workflows core extension initializes | `Workflows extension not initialized` |

Extensions that use `ctx.workflows.dispatch()` should declare `"workflows"` in their manifest `dependencies` to ensure correct initialization order.

## Agent Execution (`ctx.agent`)

| Method                          | Description                                                                            |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `ctx.agent.run(job, opts)`      | Run a sub-agent synchronously within a queue job. Core owns model, API key, and shell. |
| `ctx.agent.enqueue(name, data)` | Submit a job to the core Agents queue (fire-and-forget). Returns job ID.               |

Both accept an optional model `intent` (`"chat"`, `"vision"`, `"embedding"`) to run on the model selected for that intent instead of the default. For `enqueue`, if the intent's model cannot be resolved (e.g. no vision-capable model), the job logs a warning and falls back to the default model; images in the session are then replaced with a placeholder.

`ctx.agent.run` is for extensions that process their own queue jobs and need an agent inline. `ctx.agent.enqueue` is for extensions that want to trigger agent work asynchronously. See [Running Sub-Agents](/developers/extensions/tools-and-data/#running-sub-agents) for examples.

## Config (`ctx.config`)

| Method                          | Description                                                         |
| ------------------------------- | ------------------------------------------------------------------- |
| `ctx.config.get(key, default?)` | Read `EXT_{NAME}_{KEY}` env var (auto-coerced) or persisted setting |

See [Configuration](/developers/extensions/getting-started/#configuration) for the full resolution order and settings schema.

## Secrets (`ctx.secrets`)

| Method                               | Description                                                                 |
| ------------------------------------ | --------------------------------------------------------------------------- |
| `ctx.secrets.get(key)`               | Retrieve a secret (ACL-checked, audited)                                    |
| `ctx.secrets.set(key, value, opts?)` | Store an encrypted secret                                                   |
| `ctx.secrets.delete(key)`            | Delete one of the extension's secrets (audited); returns whether it existed |
| `ctx.secrets.keys()`                 | List the keys of the extension's secrets (no values)                        |

Secret descriptions from `secretsSchema` are translated through `secrets.<KEY>.description` in the extension's catalogs (see [Translations](/developers/extensions/extension-ui/#manifest-and-schema-metadata)).

See [Secrets Management](/reference/secrets/) for the vault architecture and ACL model.

## Skills (`ctx.skills`)

| Method                     | Description                                            |
| -------------------------- | ------------------------------------------------------ |
| `ctx.skills.resolve(name)` | Resolve a skill name to its entry                      |
| `ctx.skills.names()`       | Get names of all loaded skills from enabled extensions |
| `ctx.skills.rescan()`      | Trigger full skill re-discovery                        |

See [Skills](/developers/extensions/tools-and-data/#skills) for bundling skills with an extension.

## Step Types (`ctx.stepTypes`)

| Method                                  | Description                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ctx.stepTypes.register(type, handler)` | Register a custom workflow step type (see [Custom Workflow Step Types](/developers/extensions/workflow-step-types/)) |
| `ctx.stepTypes.get(type)`               | Look up a registered step type handler by name                                                                            |
| `ctx.stepTypes.list()`                  | Serialized metadata of all registered step types (without the engine's own `agent` and control-flow types)                |

## Trigger Types (`ctx.triggerTypes`)

| Method                                           | Description                                                                                                                         |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.triggerTypes.register(type, definition)`    | Register a workflow trigger type (see [Custom Workflow Trigger Types](/developers/extensions/workflow-trigger-types/))         |
| `ctx.triggerTypes.fire(type, payload, options?)` | Start every active workflow with this trigger type (only for types this extension registered); returns the runs                    |
| `ctx.triggerTypes.get(type)`                     | Look up a registered trigger type by name (any extension's)                                                                         |
| `ctx.triggerTypes.list()`                        | Serialized metadata of all registered trigger types (payload schemas as JSON Schema)                                                |

## Chat Cards (`ctx.present`)

| Method                                   | Description                                                                                                                               |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.present.register(name, definition)` | Register the chat card type `<extension>:<name>` for the sandbox program `present`; returns the full type (see [Chat Cards](/developers/extensions/extension-ui/#chat-cards)) |

## Connections (`ctx.connectionTypes`, `ctx.connections`)

| Method                                           | Description                                                                                                    |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `ctx.connectionTypes.register(type, definition)` | Register a connection type (see [Custom Connection Types](/developers/extensions/connection-types/))      |
| `ctx.connectionTypes.list()`                     | All available connection types, core and extensions (fields as JSON Schema)                                    |
| `ctx.connections.list()`                         | All connections set up on the Connections page, without secret values                                          |
| `ctx.connections.get(name)`                      | One connection without secret values, or `null`                                                                |
| `ctx.connections.resolve(name, { consumer })`    | The connection's access data with decrypted secrets; throws unless the connection's consumers allow `consumer` |
| `ctx.connections.registerUsageProvider(fn)`      | Report what of the extension uses a connection (see below)                                                     |

When an extension keeps its own references to connections (like the MCP extension's servers), it registers a usage provider, so the Connections page lists them under **Used by** and deleting a used connection through the API answers `409`. The provider gets a connection name and returns `{ label, route? }[]` (or a promise of it): `label` is the item's name, `route` an app route that shows it (e.g. `/mcp`). A provider that throws is logged and skipped. Providers are removed when the extension is disabled.

```typescript
ctx.connections.registerUsageProvider((connection) =>
  serversUsingConnection(getAllServers(ctx.db), connection).map((label) => ({ label, route: "/mcp" })),
);
```

## Dynamic Items (`ctx.dynamicItems`)

| Method                                       | Description                                                                                                                                                           |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.dynamicItems.register(name, fn)`        | Register a dynamic item provider (`() => string[]`) that populates an array property's `availableItems` at request time, for settings and step type schema enrichment |
| `ctx.dynamicItems.registerDefault(name, fn)` | Register a dynamic default provider (`() => string`) that resolves a scalar property's `default` at request time                                                      |
| `ctx.dynamicItems.invalidate()` | Tell connected clients the provider values changed, so open forms and step dropdowns refetch them |

Both providers enrich a schema when it is served to the frontend. Reference a provider by name from a schema property:

- **`dynamicItems: "<name>"`** on an array property populates its `availableItems` (used for multiselect/tags fields).
- **`dynamicDefault: "<name>"`** on a scalar (string) property replaces its `default`. This surfaces a runtime-discovered value (e.g. an auto-detected binary path) as an editable field default. When the provider returns an empty string, the static `default` is left untouched.

```typescript
async initialize(ctx) {
  // Prefill a settings field with a value discovered at startup, kept editable.
  const discovered = Bun.which("fpcalc") ?? "";
  ctx.dynamicItems.registerDefault("fpcalc-discovered", () => discovered);
}
```

```typescript
// In the extension's settingsSchema:
fpcalcPath: Type.String({
  title: "fpcalc Path",
  default: "", // static fallback
  dynamicDefault: "fpcalc-discovered", // resolved at request time
});
```

Providers are global and resolved at request time, so their values stay current. Call `ctx.dynamicItems.invalidate()` after runtime data changes that affect provider values; connected clients then refetch enriched schemas. If a provider is not registered or throws, the property's existing static `availableItems` / `default` is preserved.

## Status (`ctx.status`)

| Method                             | Description                                                 |
| ---------------------------------- | ----------------------------------------------------------- |
| `ctx.status.setWarnings(warnings)` | Replace this extension's runtime warnings; `[]` clears them |

Use warnings for problems that need operator attention while the extension keeps running, such as a configured resource that no longer exists. They appear as a banner at the top of the extension's settings and as an amber icon in the extension list. Unlike an `initialize()` error, they don't mark the extension as failed. Warnings live in memory only and are cleared when the extension is deactivated. Blank entries are dropped and duplicates collapsed, and connected clients refresh only when the list actually changes, so calling it repeatedly with the same list is cheap. Like log output, warnings are not translated.

```typescript
function checkWorkflow(ctx: ExtensionContext): void {
  const name = ctx.config.get<string>("WORKFLOW", "");
  const missing = name !== "" && !ctx.workflows.names().includes(name);
  ctx.status.setWarnings(missing ? [`Workflow "${name}" does not exist.`] : []);
}
```

## State

| Method                | Description                                |
| --------------------- | ------------------------------------------ |
| `ctx.isEnabled()`     | Check whether this extension is enabled    |
| `ctx.isEnabled(name)` | Check whether another extension is enabled |

## Internal (Privileged)

| Property                                                     | Description                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.internal?.variables`                                    | Optional plaintext global-variable store for trusted core integrations; values have no ACL or encryption.                                                                                                                                                                             |
| `ctx.internal?.hitl`                                         | Optional human-task service, present only when `HITL_ENABLED=true`.                                                                                                                                                                                                                   |
| `ctx.internal?.portal`                                       | Optional portal launcher API, present only when `HITL_ENABLED=true`.                                                                                                                                                                                                           |
| `ctx.internal?.secrets.resolveAs(key, consumer)`             | Resolve a secret with a custom consumer identity (e.g. for workflow templates)                                                                                                                                                                                                        |
| `ctx.internal?.secrets.canResolveAs(key, consumer)` | Whether `resolveAs` would find a secret the consumer may read, without decrypting it or writing an audit entry |
| `ctx.internal?.identity.usernameOf(userId)` | Username of any account, to name who did something recorded by user id; undefined when the account is gone |
| `ctx.internal?.identity.listOperatorUsernames()`             | Usernames of the accounts an extension may act as: enabled operators without the `admin` or `system` role (e.g. for a "run as" dropdown via `dynamicItems`)                                                                                                                           |
| `ctx.internal?.identity.mintToken(username, ttlMs?)`         | Short-lived bearer token to call the API as that operator (logged with the extension name); null for any account not listed above                                                                                                                                                     |
| `ctx.internal?.extensions.list()`                            | Loaded extensions with name, version, source, directory, state, enabled flag, and activation error                                                                                                                                                                                    |
| `ctx.internal?.extensions.lastLoadFailure(dir)`              | Why the extension in a directory last failed to load (import, validation, dependencies), or null                                                                                                                                                                                      |
| `ctx.internal?.extensions.sync(folder)`                      | Ask the external directory watcher to load or unload one folder of `externalDir` (use after moving extension folders); resolves once processed with the folder's state: `active`, `suspended` (with `enabled` and `error`), `failed` (this sync's load attempt failed), or `unloaded` |
| `ctx.internal?.identity.registerOwnerCounter(kind, counter)` | Refuse deleting a user the extension still acts as (`counter(username)` > 0); kept per extension, so it cannot replace core or other extensions' counters; returns an unregister function for `shutdown()`                                                                            |
