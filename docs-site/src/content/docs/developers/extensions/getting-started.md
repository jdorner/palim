---
title: Writing Extensions - Getting Started
description: Import rules, a minimal extension skeleton, configuration, logging, and the extension lifecycle.
sidebar:
  label: Getting Started
  order: 1
---

Extensions are self-contained modules that hook into the agent system. Each extension can register tools, HTTP routes, job queues, agent event subscriptions, workflow step types, dynamic schema providers, and compiled Svelte UI pages through `ExtensionContext`. They can ship translation catalogs for UI and manifest metadata.

This section covers the basics of authoring an extension. See also:

- [ExtensionContext API](/developers/extensions/extension-context/) - the full context API reference
- [External Extensions](/developers/extensions/external-extensions/) - extensions that live outside the core tree
- [Tools, Sub-Agents & Data](/developers/extensions/tools-and-data/) - registering tools, running agents, persistence, and skills
- [Sandbox Programs](/developers/extensions/sandbox-programs/) - shell commands the agent invokes inside the sandbox
- [Custom Workflow Step Types](/developers/extensions/workflow-step-types/) - adding new node types to the workflow graph
- [Custom Workflow Trigger Types](/developers/extensions/workflow-trigger-types/) - offering events an extension detects as workflow triggers

## Import Rules

Extensions must **not** import from `@src/` paths. This boundary is enforced by a Biome lint rule. Test files (`*.test.ts`) are exempt, so tests can use core test helpers such as `@src/test/db`.

Allowed imports:

| What you need                                                           | Import from                              |
| ----------------------------------------------------------------------- | ---------------------------------------- |
| Extension API types (`Extension`, `ExtensionContext`, `QueueJob`, etc.) | `@ext/types`                             |
| Skill script utilities (`createCommand`, `SkillScriptContext`, etc.)    | `@ext/sdk`                               |
| JSON / schema helpers (`extractJson`, `validateJsonOutput`, `validateJsonSchema`, `compileOutputSchema` for a step's `outputSchema` shorthand) | `@ext/sdk`                               |
| TypeBox error formatting (`formatValidationErrors`) and file watching (`FileWatcher`)                                                          | `@ext/sdk`                               |
| Outbound HTTP to agent- or user-chosen URLs (`safeFetch`, `allowHostsFromSetting`): refuses private targets, caps the body                     | `@ext/sdk`                               |
| Files within your own extension                                         | `./store`, `./schema`, etc.              |
| External npm packages                                                   | `@sinclair/typebox`, `drizzle-orm`, etc. |
| Node built-ins                                                          | `node:path`, `node:fs`, etc.             |

Everything an extension needs from the core is available through `ExtensionContext` or the SDK module.

## Getting Started

Create a new directory under `src/extensions/` with an `index.ts` that default-exports an `Extension` object:

```text
src/extensions/
├── core/              # Core extensions (non-deactivatable)
│   ├── filewatcher/
│   ├── scheduler/
│   ├── webhooks/
│   └── workflows/
└── my-extension/      # Optional extensions live at the top level
    └── index.ts
```

The registry discovers extensions automatically at startup - just drop your folder in and restart. Core extensions (in `core/`) set `core: true` in their manifest and cannot be disabled.

### Minimal Extension

```typescript
import type { Extension } from "@ext/types";

const extension: Extension = {
  manifest: {
    name: "my-extension", // lowercase, hyphens allowed: ^[a-z][a-z0-9-]*$
    version: "1.0.0",
    description: "What it does", // optional - shown under Settings > Extensions
    dependencies: [], // optional - names of extensions that must load first
    // settingsSchema: Type.Object({ ... }), // optional - see Settings Schema
    // secretsSchema: [{ key: "API_TOKEN", description: "...", required: true }], // optional, at most 20
    // ui: { navigation: [...], pages: [...] }, // optional - see Extension UI
    // core: true,          // optional - prevents disabling via UI/API
    // deprecated: "Use other-extension instead.", // optional - see Deprecating an Extension
  },

  async initialize(ctx) {
    // Register tools, routes, queues, events here
  },

  async shutdown() {
    // Clean up resources (connections, timers, etc.)
  },
};

export default extension;
```

## Configuration

Extensions read config from environment variables following the convention:

```text
EXT_{EXTENSION_NAME_UPPERCASE}_{KEY}
```

For an extension named `my-extension`:

```ini
EXT_MY_EXTENSION_API_TOKEN=abc123
EXT_MY_EXTENSION_POLL_INTERVAL=5000
```

Access values via `ctx.config.get(key)` - values are auto-coerced (`"true"` -> boolean, numeric strings -> number, JSON strings -> parsed objects):

```typescript
async initialize(ctx) {
  const token = ctx.config.get("API_TOKEN");
  if (!token) throw new Error("EXT_MY_EXTENSION_API_TOKEN is required");
}
```

Throwing during `initialize()` places the extension in suspended state with the error recorded. The extension remains visible in the UI and can be re-activated after the issue is resolved.

### Settings Schema

Extensions can declare a `settingsSchema` in their manifest to enable UI-based configuration. The schema is a TypeBox `Type.Object()` that describes all configurable settings. Titles and descriptions stay English in the code; translate them in the extension's catalogs (`settings.<prop>.title` / `.description`, see [Translations](/developers/extensions/extension-ui/#manifest-and-schema-metadata)):

```typescript
import { Type } from "@sinclair/typebox";
import type { Extension } from "@ext/types";

const extension: Extension = {
  manifest: {
    name: "my-extension",
    version: "1.0.0",
    settingsSchema: Type.Object({
      pollingInterval: Type.Number({
        title: "Polling Interval",
        description: "How often to poll in milliseconds",
        default: 5000,
        minimum: 1000,
      }),
      apiEndpoint: Type.String({
        title: "API Endpoint",
        description: "External service URL",
        minLength: 1,
      }),
      mode: Type.Union([Type.Literal("fast"), Type.Literal("balanced"), Type.Literal("thorough")], {
        title: "Processing Mode",
        default: "balanced",
      }),
      secretKey: Type.String({
        title: "Secret Key",
        sensitive: true,
        description: "API authentication key (masked in the UI)",
      }),
      instructions: Type.String({
        title: "Custom Instructions",
        description: "Multi-line prompt or instructions (newlines preserved)",
        multiline: true,
        default: "Line one\nLine two",
      }),
    }),
  },

  async initialize(ctx) {
    // Typed access with default - returns number, no cast needed
    const interval = ctx.config.get<number>("POLLING_INTERVAL", 5000);

    // Without default - returns ConfigValue | undefined
    const endpoint = ctx.config.get("API_ENDPOINT");
  },

  async shutdown() {},
};

export default extension;
```

**Config resolution order** (highest precedence first):

1. Environment variable `EXT_{NAME}_{KEY}` - always wins (ops override)
2. Persisted value from SQLite (set via the web UI)
3. `default` from the schema property
4. Caller-provided `defaultValue` argument

**Supported schema types for the UI:**

| TypeBox type                           | Rendered as                   |
| -------------------------------------- | ----------------------------- |
| `Type.String()`                        | Text input                    |
| `Type.String()` with `multiline: true` | Textarea (preserves newlines) |
| `Type.Number()` / `Type.Integer()`     | Number input (with min/max)   |
| `Type.Boolean()`                       | Toggle switch                 |
| `Type.Union([Type.Literal(...), ...])` | Select dropdown               |
| String with `sensitive: true`          | Password input (masked)       |

**Schema annotations:**

| Keyword                   | Purpose                                                     |
| ------------------------- | ----------------------------------------------------------- |
| `title`                   | Form label (falls back to property key)                     |
| `description`             | Help text beneath the control                               |
| `default`                 | Initial value when nothing is persisted                     |
| `sensitive`               | Masks the value in the UI and API responses                 |
| `multiline`               | Renders a resizable textarea instead of a single-line input |
| `minimum` / `maximum`     | Number constraints                                          |
| `minLength` / `maxLength` | String length constraints                                   |

**Reacting to settings changes:**

Extensions can subscribe to `settings:changed` events if they need to re-initialize when settings are updated via the UI:

```typescript
async initialize(ctx) {
  ctx.events.on("settings:changed", (event) => {
    ctx.log.info("Settings changed, re-reading config...");
    // Re-read values on next config.get() call (cache is auto-invalidated)
  });
}
```

For most extensions, no explicit subscription is needed - `ctx.config.get()` automatically reads fresh values after a settings change.

Inside a handler, read the new values with `ctx.config.get()`, not from `event.values`: those are the values saved in the UI and bypass the `EXT_<NAME>_<KEY>` environment overrides that `ctx.config.get()` applies first.

**Deriving defaults from the schema:**

When calling `ctx.config.get()` with a fallback value, reference the schema's `default` instead of duplicating the literal. This keeps the single source of truth in the manifest:

```typescript
export const manifest = {
  name: "my-extension",
  version: "1.0.0",
  settingsSchema: Type.Object({
    outputPath: Type.String({
      title: "Output path",
      default: "data/reports/output.xlsx",
    }),
  }),
} satisfies ExtensionManifest;

// In initialize() or any helper that has access to the manifest:
const outputPath = ctx.config.get<string>("OUTPUT_PATH", manifest.settingsSchema.properties.outputPath.default);
```

If you need the default in a separate file (e.g. route handlers), export the manifest and import it where needed:

```typescript
// routes.ts
import { manifest } from "./index";

const outputPath = ctx.config.get<string>("OUTPUT_PATH", manifest.settingsSchema.properties.outputPath.default);
```

## Logging

Every extension receives a pre-scoped logger via `ctx.log`. Use it instead of importing the `logging` package directly.

```typescript
let log: import("logging").Logger;

const extension: Extension = {
  manifest: { name: "my-extension", version: "1.0.0" },

  async initialize(ctx) {
    log = ctx.log;
    log.info("Initialized");
  },

  async shutdown() {
    log.info("Shutting down");
  },
};
```

## Dependencies

If your extension depends on another extension loading first, list it in the manifest:

```typescript
manifest: {
  name: "my-extension",
  version: "1.0.0",
  dependencies: ["notifier"],  // "notifier" will initialize before this extension
}
```

Circular dependencies are detected and the affected extensions are excluded from loading.

## Lifecycle Summary

1. Registry scans `src/extensions/*/index.ts` and `src/extensions/core/*/index.ts`
2. Validates each module's manifest and interface
3. Resolves dependency order (topological sort)
4. For each extension in order:
   - If disabled in the database: added to the registry as **suspended** (no `initialize()` call)
   - If enabled: `initialize(context)` is called; on failure the extension is suspended with the error recorded
5. On shutdown (SIGINT/SIGTERM), calls `shutdown()` in reverse order
6. Cleans up all registered tools, routes, queues, event subscriptions, UI events, and step types

External extensions may also expose Svelte pages. Their bundles are compiled
from `ui/` and served under `/ext-ui/`; their locale catalogs reload with the
extension. The public `@ext/types` and `@ext/sdk` boundaries remain the only
supported core APIs. Privileged portal/HITL integrations are exposed only by
explicit optional internals, not by importing server modules.

### Enable / Disable (Runtime)

Toggling an extension via the UI or `PUT /api/extensions/:name` triggers a full lifecycle transition:

- **Disable**: calls `shutdown()`, tears down all registrations (tools, routes, queues, events), extension enters suspended state. Takes effect immediately.
- **Enable**: creates a fresh `ExtensionContext`, calls `initialize()`. If initialization fails (e.g. missing credentials), the extension remains suspended and the error is returned to the caller (HTTP 422).

This means disabling an extension **fully stops** it -- no background polling, no queue processing, no event handling.

### Unload (Extension Removal)

`unloadOne()` deactivates the extension (same as disable) and then removes it from the registry entirely. The extension disappears from the UI and its skills are removed from the skill map.

### Core Extensions

Extensions with `core: true` in their manifest are always enabled and cannot be disabled via the API or UI.

### Deprecating an Extension

Set `deprecated` in the manifest to one sentence that says why and what to use instead:

```typescript
manifest: {
  name: "error-analyzer",
  version: "1.2.0",
  deprecated: "Replaced by the error-workflow extension, which starts a workflow of your choice for every failure.",
}
```

A deprecated extension keeps working and can still be installed and enabled. Palim marks it:

- **Settings → Extensions** shows a _Deprecated_ badge next to its name, with the sentence as tooltip, and the sentence above its settings.
- The [Extension Hub](/extensions/extension-hub/) catalog shows the same badge. The hub reads it from `package.json` (see [Version and description](/developers/extensions/external-extensions/#packagejson)).
- The server log warns each time the extension starts.

A blank string counts as not deprecated. Translate the sentence with the key `deprecated` in the extension's catalogs, like `description` (see [Translations](/developers/extensions/extension-ui/#manifest-and-schema-metadata)).
