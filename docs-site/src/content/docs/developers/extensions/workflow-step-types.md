---
title: Custom Workflow Step Types
description: Add new deterministic node types to the workflow graph, with config schemas, output schemas, input validation, and form rendering.
sidebar:
  label: Workflow Step Types
  order: 6
---

Extensions can register custom workflow step types that execute deterministic logic (no LLM) as part of multi-step workflows. This allows extensions to add new node types to the workflow graph.

## Registering a Step Type

Call `ctx.stepTypes.register()` during `initialize()`:

```typescript
import { Type } from "@sinclair/typebox";
import type { Extension, StepTypeHandler, StepExecutionContext } from "@ext/types";

const handler: StepTypeHandler = {
  // Validates the step's config (the fields other than `type`). The step slug
  // is its key in the workflow's `steps` map, not an inline property.
  schema: Type.Object({
    mode: Type.Union([Type.Literal("create"), Type.Literal("append")]),
    path: Type.String({ minLength: 1 }),
    filename: Type.String({ minLength: 1 }),
  }),
  // Describes the shape of the value `execute` returns. Declare exactly the
  // top-level properties your result object has - the editor uses this for
  // deep `{{steps.<slug>.result.<path>}}` autocomplete and validation.
  outputSchema: Type.Object({
    filePath: Type.String({ description: "Absolute path to the written file." }),
    rowCount: Type.Number({ description: "Number of data rows written." }),
  }),
  label: "Excel Writer",
  description: "Writes rows to an Excel file in the work directory.",
  icon: "TableIcon", // a StepIconName from the frontend icon registry

  async execute(stepDef: Record<string, unknown>, ctx: StepExecutionContext) {
    // Strip the engine-managed fields (slug, type) and the passthrough
    // outputSchema before reading config values.
    const { slug: _slug, type: _type, outputSchema: _os, ...config } = stepDef;
    const { path, filename } = config as { path: string; filename: string };

    // Resolve template expressions in config fields
    const { resolved: resolvedPath } = await ctx.resolveTemplate(path);

    // Do the work...
    await ctx.jobLog(`Writing to ${resolvedPath}/${filename}`);

    // Return value becomes available as {{steps.<slug>.result}}.
    // Its keys must match the outputSchema above.
    return { filePath: `${resolvedPath}/${filename}`, rowCount: 42 };
  },
};

const extension: Extension = {
  manifest: { name: "excel-writer", version: "1.0.0" },

  async initialize(ctx) {
    ctx.stepTypes.register("excel", handler);
  },

  async shutdown() {},
};

export default extension;
```

Step labels, descriptions, and config field titles/descriptions are translated through `steps.<type>.label`, `steps.<type>.description`, and `steps.<type>.config.<prop>.title` / `.description` in the extension's catalogs (see [Translations](/developers/extensions/extension-ui/#manifest-and-schema-metadata)).

### Documenting a Step Type

The agent learns about step types from the sandbox `workflow` command, not from a static skill. `workflow step-types` lists every available type (engine and extension-registered) with its `description`, `workflow step-types --search "<terms>"` filters that list by keyword, and `workflow step-types <type>` shows one type in full: its config fields and result fields (rendered from `schema` and `outputSchema`, including their `description`s) followed by the handler's `docs`.

Put a JSON5 example and anything the schemas can't say into `docs`: when to use the step, defaults, pitfalls, and how its result is typically consumed. Don't repeat the field list. Keeping the Markdown in a file next to the handler avoids escaping code fences in a template literal:

```typescript
async initialize(ctx) {
  const docs = await Bun.file(`${import.meta.dir}/stepDocs/excel.md`).text();
  ctx.stepTypes.register("excel", { ...handler, docs });
}
```

`docs` is English only and is not translated.

## StepTypeHandler Interface

| Field           | Type                                                                       | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema`        | `TObject`                                                                  | TypeBox schema for validating the step config (excluding `slug` and `type`)                                                                                                                                                                                                                                                                                                                                                                                                              |
| `label`         | `string`                                                                   | Human-readable label shown in the workflow editor dropdown and graph nodes                                                                                                                                                                                                                                                                                                                                                                                                               |
| `description`   | `string?`                                                                  | Optional one- or two-sentence explanation of what the step does, shown in the detail pane of the editor's step picker (and matched by its search field)                                                                                                                                                                                                                                                                                                                                  |
| `docs`          | `string?`                                                                  | Optional Markdown reference for workflow authors and the agent: a JSON5 example, field semantics beyond the field descriptions, and runtime behavior. Shown by `workflow step-types <type>` and searched by `workflow step-types --search`. See [Documenting a Step Type](#documenting-a-step-type).                                                                                                                                                                                     |
| `icon`          | `StepIconName?`                                                            | Optional icon identifier - one of the `StepIconName` keys in the frontend icon registry (`frontend/src/lib/ui/iconRegistry.ts`), e.g. `"TableIcon"`. NOT an emoji or arbitrary string. Omitting it falls back to a generic gear icon.                                                                                                                                                                                                                                                    |
| `inputSchema`   | `TSchema?`                                                                 | Optional TypeBox schema describing the expected input data from the preceding step. Used for automatic validation and agent repair.                                                                                                                                                                                                                                                                                                                                                      |
| `outputSchema`  | `TSchema \| ((stepDef) => TSchema \| undefined)?`                          | Optional description of the result shape. Either a **static** TypeBox schema (fixed for every step of this type) or a **function** that derives the schema from the step's own config (for results whose shape depends on configuration). Serialized to JSON Schema by the registry and surfaced to the editor for deep `{{steps.<slug>.result.<path>}}` autocomplete and path validation. Omitting it has no runtime effect. See [Declaring Output Schemas](#declaring-output-schemas). |
| `selfReference`      | `boolean?`                                                                 | When `true`, a step of this type inside an iterator body may reference its own result (`{{steps.<own-slug>.result...}}`) to read the previous pass's value. The handler must give such references a value on the first pass, when no previous result exists. For example, `set-variables` supplies zero values via `ctx.resolveTemplate(value, { stepResults: { [ctx.stepSlug]: current } })`. The editor offers self-references only for these types, and the validator warns about them for all others.                                   |
| `selfReferenceOrder` | `{ list: string; name: string }?`                                          | Optional, for `selfReference` types that set their result fields one by one in the order of a config list: item `i` of `config[list]` sets the field named `item[name]`. Outside an iterator body, a template field inside item `i` may then reference the fields of the items before it. The validator accepts exactly those, and the editor offers exactly those. `set-variables` declares `{ list: "variables", name: "name" }`.                                                                                                         |
| `validateInput` | `(output, stepDef) => StepInputValidation \| Promise<StepInputValidation>` | Optional method for domain-specific input validation beyond what `inputSchema` can express. Takes precedence over `inputSchema` when both are present.                                                                                                                                                                                                                                                                                                                                   |
| `validateConfig`     | `(config) => StepConfigIssue[]`                                            | Optional check of rules about the step's own config that `schema` cannot express, such as conflicting fields or references to things that don't exist (an unknown table). Runs at authoring time (`workflow validate`/`write`, editor warnings) after the schema check passes, on the unresolved config without `slug`/`type`/`outputSchema`; skip templated values. Returns `{ field, message }` entries, shown as warnings. Must have no side effects and not throw, but may read current state. Enforce the same rules in `execute` too.                                                                                                              |
| `execute`       | `(stepDef, ctx) => Promise<unknown>`                                       | The execution logic; receives the full step definition and a scoped context                                                                                                                                                                                                                                                                                                                                                                                                              |

> **Icon names:** `icon` must be one of the `StepIconName` values defined in `shared/extensions.ts` (`STEP_ICON_NAMES`), each mapping to a `phosphor-svelte` component in `frontend/src/lib/ui/iconRegistry.ts` (e.g. `"TableIcon"`, `"TerminalWindowIcon"`, `"GlobeIcon"`, `"RobotIcon"`). Using a name outside that set fails the frontend type-check. To add a new icon, add the name to `STEP_ICON_NAMES` and register the matching component.

## Declaring Output Schemas

An **output schema** describes the shape of the value a node produces, so the editor can offer deep property-path autocomplete and non-fatal path validation for `{{steps.<slug>.result.<path>}}` (and `{{trigger.payload.<path>}}`) expressions. Without one, autocomplete stops at `result` / `payload`.

There are two ways an output schema is provided, resolved in this precedence order:

1. **A hand-authored `outputSchema` in the workflow JSON5** (on the trigger or the individual step). This always wins for that node.
2. **The step-type handler's declared `outputSchema`** (the field on `StepTypeHandler`). Used automatically for any step of that type when the definition does not hand-author one. It may be a **static** schema or a **function derived from the step's config** - see [Config-derived output schemas](#config-derived-output-schemas-dynamic).

If neither is present, the node contributes no output completions.

Regardless of source, the schema reaches the editor as JSON Schema: handler TypeBox schemas are serialized by the registry, and the friendly JSON5 type-hint shorthand is compiled to JSON Schema when the workflow-detail payload is assembled. Both representations produce the same autocomplete behavior.

### Handler-declared output schemas (recommended for custom step types)

Declare `outputSchema` on your `StepTypeHandler` as a TypeBox schema whose top-level properties are exactly the keys your `execute` returns. This gives every workflow that uses your step type autocomplete and validation for free - no per-workflow authoring required.

```typescript
import { Type } from "@sinclair/typebox";
import type { StepTypeHandler } from "@ext/types";

const handler: StepTypeHandler = {
  schema: Type.Object({
    /* config fields */
  }),
  outputSchema: Type.Object({
    exitCode: Type.Number({ description: "The command's exit code." }),
    stdout: Type.String({ description: "Standard output from the command." }),
    stderr: Type.String({ description: "Standard error output from the command." }),
  }),
  label: "Sandbox Command",
  async execute(stepDef, ctx) {
    // ...
    return { exitCode, stdout, stderr }; // keys match outputSchema
  },
};
```

Guidance:

- Declare every top-level property your result object has, and none it does not. This keeps completion and validation honest.
- For fields that are only sometimes present, wrap them in `Type.Optional(...)` - they still appear in autocomplete.
- Use `description`, `enum` (`Type.Union([Type.Literal(...)])`), and `default` annotations; the editor surfaces them as dropdown metadata.
- For a terminal step that never returns a result (it throws), declare `Type.Object({})`.
- The `outputSchema` field is passed through the step definition at execution time, so strip it alongside `slug` and `type` when reading config: `const { slug: _s, type: _t, outputSchema: _os, ...config } = stepDef;`.
- Declaring `outputSchema` has **no runtime effect** - it is metadata only. A step whose handler omits it produces the identical result and status.

### Config-derived output schemas (dynamic)

Some step types produce a result whose _shape_ depends on their configuration. A classifier, for example, might return one answer per configured question, keyed by the question name - so a static schema cannot describe `{{steps.<slug>.result.answers.<name>.<field>}}` because it does not know the names or per-answer shapes ahead of time.

For these, set `outputSchema` to a **function** instead of a static schema:

```typescript
outputSchema?: TSchema | ((stepDef: Record<string, unknown>) => TSchema | undefined);
```

The function receives the serialized step definition (config fields flat, with `slug` and `type` included) and returns a TypeBox schema built from that config. The editor then completes and validates the exact, config-specific result paths.

```typescript
import { Type, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { StepTypeHandler } from "@ext/types";

// A base shape used when config is absent or not yet valid.
const BASE = Type.Object({
  answers: Type.Record(Type.String(), Type.Unknown()),
});

/** Derive the result schema from the step's `questions` config. */
function resolveOutputSchema(stepDef: Record<string, unknown>): TSchema {
  const questions = (stepDef as { questions?: unknown }).questions;
  if (questions === null || typeof questions !== "object" || Array.isArray(questions)) {
    return BASE;
  }

  const answerProps: Record<string, TSchema> = {};
  for (const [name, q] of Object.entries(questions as Record<string, unknown>)) {
    if (!Value.Check(QuestionSchema, q)) continue; // skip malformed (mid-edit) entries
    const options = Object.keys((q as { criteria: Record<string, string> }).criteria);
    answerProps[name] = Type.Object({
      // A union of literals becomes an enum in JSON Schema, so the editor
      // completes the exact option values (not just "string").
      choice: options.length > 0 ? Type.Union(options.map((o) => Type.Literal(o))) : Type.String(),
      confidence: Type.Number(),
    });
  }

  if (Object.keys(answerProps).length === 0) return BASE;
  return Type.Object({ answers: Type.Object(answerProps) });
}

const handler: StepTypeHandler = {
  schema: Type.Object({
    /* ...including `questions`... */
  }),
  outputSchema: resolveOutputSchema, // function, not a static schema
  label: "Classifier",
  async execute(stepDef, ctx) {
    /* ... */
  },
};
```

The function must be **pure and defensive**, because it runs during editing against configs that may be partial or invalid:

- Return a sensible base schema (or `undefined`) rather than throwing. A thrown error is caught and treated as "no schema".
- When the registry serializes the step **type** for the palette (no step instance exists yet), the function is invoked with an empty object `{}`. Handle that by returning your generic base shape.
- Typing an enum-like field as a union of `Type.Literal(...)` values (as with `choice` above) lets the editor complete the exact allowed values, not just the primitive type.

Both the editor's autocomplete and the load-time path validation resolve the schema through the same path, so a config-derived schema strengthens both consistently.

### Built-in trigger schemas

Filewatcher and scheduler triggers have built-in output schemas derived from their event payloads. These activate automatically without any configuration:

- **filewatcher**: `{ source, id, slug, filename, event }` (all strings)
- **schedule**: `{ source, id, slug, description, label }` (all strings)

Webhook and manual triggers have no built-in schema since their payload is user-defined. Trigger types registered by extensions bring their own schema (see [Custom Workflow Trigger Types](/developers/extensions/workflow-trigger-types/)).

### Hand-authored output schemas in workflow definitions

For `agent` and `trigger` nodes (which have no handler to declare a schema), or to override a handler's declared schema for one specific step, add an `outputSchema` field directly to a trigger or step in the JSON5. This uses the friendly **type-hint shorthand**: values are either type-hint strings (terminal) or nested objects (non-terminal). The engine compiles this shorthand to JSON Schema when building the editor payload:

| Shorthand                           | Meaning                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"string"`, `"number"`, `"boolean"` | Primitive value                                                                                                                                             |
| `"date"`                            | A date as text `YYYY-MM-DD`; an agent answer with another notation is refused                                                                               |
| `"object"`                          | Open object: any sub-path is accepted (use for maps with dynamic keys)                                                                                      |
| `"any"`                             | Unconstrained value; the path itself resolves, sub-paths do not                                                                                             |
| `{ ... }`                           | Nested object with the listed properties                                                                                                                    |
| `[item]`                            | Array whose elements match `item`, e.g. `["string"]` or `[{ id: "string" }]`; `{{x.0.id}}` and `{{x.length}}` resolve, and iterators get the element schema |

Any other leaf string is treated as unconstrained and produces a warning. A node written as JSON Schema (`{ type: "string", format: "date" }`) is refused when the workflow is saved: in the shorthand it would mean an object with the fields `type` and `format`.

```json5
{
  name: "my-workflow",
  trigger: {
    type: "webhook",
    ref: "github-push",
    // Describes the shape of {{trigger.payload.<path>}}
    outputSchema: {
      action: "string",
      repository: {
        name: "string",
        url: "string",
        owner: { login: "string" }
      },
      sender: { login: "string" }
    }
  },
  steps: {
    "fetch-data": {
      type: "agent",
      prompt: "Fetch data for {{trigger.payload.repository.name}}",
      tools: ["exec"],
      // Describes the shape of {{steps.fetch-data.result.<path>}}
      outputSchema: {
        items: [{ id: "string", title: "string" }],
        count: "number",
        metadata: { source: "string", timestamp: "string" }
      }
    }
  },
  edges: []
}
```

With these schemas, the editor autocomplete will suggest `repository`, `action`, `sender` after typing `{{trigger.payload.`, and `name`, `url`, `owner` after `{{trigger.payload.repository.`.

An explicit `outputSchema` on a trigger overrides the built-in default for that trigger type.

A hand-authored `outputSchema` on a step replaces the handler's declared schema entirely, so restate every field you reference (e.g. `status` and `body` for `http-request`).

You don't have to write the shorthand by hand. In the workflow editor, select the trigger or a step and click **Infer from last run** in its _Output schema_ panel. It fills the shorthand from the newest run that has an object-shaped trigger payload or step result (via `GET /ext/workflows/meta/infer-schema/:name`). Review and trim it, then save.

When a trigger or step has no hand-authored schema, the editor's _Output schema_ panel shows the built-in one read-only, marked **Built-in**. **Copy and customize** turns it into an editable shorthand. A hand-authored schema is marked as replacing the built-in one, lists the fields that contradict it (unknown fields, other types), and **Reset to built-in** removes it again.

### Config path autocomplete

The `{{steps.<slug>.config.<path>}}` expressions support deep autocomplete automatically by introspecting the step's actual definition. No separate schema declaration is needed - the editor reads the step's JSON structure directly, including array index navigation (e.g. `sheets.0.columns`).

## Input Validation (Pre-Transition Checks)

When a custom step type receives data from a preceding **agent step**, the agent's output may not conform to the expected structure. By the time `execute()` runs, the preceding agent is done and cannot self-correct.

Input validation solves this by checking the agent's output **before the workflow transitions** to the next step. If validation fails, the engine feeds diagnostics back to the agent as a repair prompt (up to 2 retries). This gives the LLM a chance to fix its output without failing the entire workflow.

### Using `inputSchema` (structural validation)

For simple structural checks, declare a TypeBox schema. The engine automatically validates the agent's output against it using `Value.Check` and formats `Value.Errors` into repair instructions:

```typescript
import { Type } from "@sinclair/typebox";
import type { StepTypeHandler } from "@ext/types";

const handler: StepTypeHandler = {
  schema: Type.Object({ path: Type.String() }),
  label: "JSON Consumer",
  inputSchema: Type.Array(
    Type.Object({
      name: Type.String(),
      value: Type.Number(),
    }),
    { minItems: 1 },
  ),
  async execute(stepDef, ctx) {
    // By the time we get here, input has already been validated
    // ...
  },
};
```

### Using `validateInput` (domain-specific validation)

For checks that depend on the step's own configuration (e.g. verifying column keys match, enum literals are correct), implement `validateInput`. It receives the raw output and the target step definition:

```typescript
import type { StepTypeHandler, StepInputValidation } from "@ext/types";

const handler: StepTypeHandler = {
  schema: Type.Object({ columns: Type.Array(Type.Object({ key: Type.String() })) }),
  label: "Data Writer",

  validateInput(output: unknown, stepDef: Record<string, unknown>): StepInputValidation {
    if (typeof output !== "string") {
      return { valid: false, diagnostics: ["Expected a JSON string"] };
    }

    const parsed = JSON.parse(output);
    const expectedKeys = (stepDef as any).columns.map((c: any) => c.key);
    const actualKeys = Object.keys(parsed[0] ?? {});
    const missing = expectedKeys.filter((k: string) => !actualKeys.includes(k));

    if (missing.length > 0) {
      return {
        valid: false,
        diagnostics: [`Missing keys: ${missing.join(", ")}. Expected: ${expectedKeys.join(", ")}`],
      };
    }
    return { valid: true };
  },

  async execute(stepDef, ctx) {
    // ...
  },
};
```

### How the repair loop works

1. Agent step produces its output
2. Engine looks up the **next** step's handler
3. If the handler has `validateInput` or `inputSchema`, validation runs
4. On failure: diagnostics are sent back to the agent as a repair prompt
5. Repeat up to 2 times
6. If still invalid after retries, the step fails with the diagnostics in the job log

### `StepInputValidation` interface

```typescript
interface StepInputValidation {
  valid: boolean;
  diagnostics?: string[]; // Fed back to the agent on failure
}
```

When both `validateInput` and `inputSchema` are present, `validateInput` takes precedence (the engine does not run both).

## StepExecutionContext

The `execute` function receives a `StepExecutionContext` (not the full `ExtensionContext`):

| Property/Method                 | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.resolveTemplate(template)` | Resolve `{{...}}` expressions (trigger payload, step results, step configs, variables, run metadata, env, and secrets)                                                                                                                                                                                                                                                                                                                                                                                     |
| `ctx.log`                       | Logger instance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `ctx.workDir`                   | Absolute path to the agent's work directory                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ctx.fs`                        | Filesystem (`SandboxFs` from `@ext/types`) scoped to `workDir`, mirroring the `fs` given to sandbox command handlers. Exposes an async, Node-fs-like API (`readFile`, `readFileBuffer`, `writeFile`, `mkdir`, `readdir`, `stat`, `exists`, `rm`, `resolvePath`). Resolve paths relative to the work-directory root (e.g. `"outbox/report.xlsx"`), not the sandbox-absolute `/home/user/work/...` prefix. Prefer this over `node:fs`/`Bun.file` to keep file access scoped and consistent with the sandbox. |
| `ctx.jobLog(message)`           | Write to the job's persistent log (visible in the web UI)                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `ctx.resolveConnection(name, capabilities?)` | The access data of a connection for the step's workflow (consumer `workflow:<name>`); throws when it is missing, lacks a capability, or does not allow the workflow. See [Connection Fields in Step Types](/developers/extensions/connection-types/#connection-fields-in-step-types) |
| `ctx.signal`                    | `AbortSignal`, aborted when the step's job is cancelled. Pass it to `fetch` or the sandbox shell's `exec`, or check it, and stop; a handler that ignores it runs to the end, but the step fails with the cancel reason anyway |

## Template Expressions Available

Custom steps have access to the same template engine as built-in steps:

| Expression                                                                              | Description                                                                                   |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `{{trigger.payload}}`                                                                   | The workflow's trigger data (full object)                                                     |
| `{{trigger.payload.<path>}}`                                                            | Dot-path into the trigger payload (e.g. `trigger.payload.filename`)                           |
| `{{steps.<slug>.result}}`                                                               | Result from a completed earlier step                                                          |
| `{{steps.<slug>.result.<path>}}`                                                        | Dot-path into a step result                                                                   |
| `{{steps.<slug>.config}}`                                                               | Static config of any step in the workflow (including later steps)                             |
| `{{steps.<slug>.config.<path>}}`                                                        | Dot-path into a step's config (supports array indices, e.g. `config.sheets.0.columns`)        |
| `{{env.<VAR>}}` | Allowlisted environment variable (raw process environment; unset resolves to empty with a warning) |
| `{{secret.<KEY>}}`                                                                      | Encrypted secret (ACL-checked; only a dedicated plain reference, not an arbitrary expression) |
| `{{var.<KEY>}}`                                                                         | Plaintext global variable                                                                     |
| `{{run.id}}`, `{{run.workflow}}`, `{{run.createdBy}}`, `{{run.baseUrl}}`, `{{run.url}}` | Current run metadata                                                                          |

`env` and `secret` are deliberately unavailable inside calculated expressions;
use their dedicated plain references. Custom extension steps are distinct from
engine-native control nodes such as `if`, `case`, `iterator`, `waitFor`, `emit`,
and experimental `humanTask` (available only when HITL is enabled).

The `config` accessor is particularly useful for schema propagation: an agent step can reference a downstream step's column definitions to know what JSON structure to produce.

## Using Custom Steps in Workflows

Workflow JSON5 definitions use the registered type name directly:

```json5
{
  name: "scan-to-excel",
  trigger: { type: "filewatcher", ref: "inbox-scans" },
  steps: {
    "extract": {
      type: "agent",
      prompt: "Extract data from the document.\nOutput must match: {{steps.append-row.config.sheets.0.columns}}\nReturn ONLY a JSON array.",
      tools: ["exec"],
      skills: ["converter"]
    },
    "append-row": {
      type: "excel",
      mode: "append",
      path: "data/reports",
      filename: "documents.xlsx",
      sheets: [{
        name: "Scans",
        columns: [
          { header: "Date", key: "date" },
          { header: "Vendor", key: "vendor" },
          { header: "Amount", key: "amount", numFmt: "#,##0.00" }
        ],
        data: "{{steps.extract.result}}"
      }]
    }
  },
  edges: [
    { from: "extract", to: "append-row" }
  ]
}
```

## Frontend Rendering

Registered step types automatically appear in:

- The step type dropdown in the workflow editor
- Graph nodes with the registered label and icon
- The read-only type badge in the step sidebar

When a step type declares a `schema`, the workflow editor renders a **schema-driven configuration form** instead of a raw JSON textarea. Each schema property becomes a form field with appropriate controls (text inputs, textareas, toggles, dropdowns, multiselects). Users can toggle between the form editor and raw JSON at any time via the "Edit as JSON" / "Use form editor" links.

### Schema Annotations for Form Rendering

The form renderer uses TypeBox annotations on schema properties to determine labels, descriptions, and input types:

| Annotation                | Purpose                                                                                                                      | Example                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `title`                   | Form field label (falls back to capitalized property key)                                                                    | `title: "Output Path"`                                 |
| `description`             | Shown as an (i) tooltip icon next to the label                                                                               | `description: "Relative path to the output directory"` |
| `default`                 | Pre-populated value for new steps                                                                                            | `default: true`                                        |
| `multiline`               | Renders a textarea instead of a single-line input (strings only)                                                             | `multiline: true`                                      |
| `minimum` / `maximum`     | Number input constraints                                                                                                     | `minimum: 1`                                           |
| `minLength` / `maxLength` | String length constraints                                                                                                    | `minLength: 1`                                         |
| `dynamicItems`            | Names a provider that populates available items at runtime (arrays only)                                                     | `dynamicItems: "all-skill-names"`                      |
| `connection`              | Names a connection with the given capabilities; the core fills `availableItems` (strings only). Use `connectionField()`      | `connection: { capabilities: ["http"] }`               |
| `allowCustomItems`        | Lets a multiselect also accept free-form entries besides the offered items (arrays only; also honored in extension settings) | `allowCustomItems: true`                               |
| `dynamicDefault`          | Names a provider that resolves the field's `default` at runtime (scalar strings)                                             | `dynamicDefault: "fpcalc-discovered"`                  |
| `availableItems`          | Static option list for a multiselect (arrays) or datalist input (scalar strings)                                             | `availableItems: ["warning", "skull"]`                 |
| `allowCustomItems`        | Lets a multiselect accept typed values not in `availableItems` (arrays only)                                                 | `allowCustomItems: true`                               |
| `itemLabels`              | Display-only label map for a multiselect; the stored value stays the raw item (arrays only)                                  | `itemLabels: { warning: "⚠️ warning" }`                |

**Supported property types:**

| TypeBox type                                                        | Rendered as                                             |
| ------------------------------------------------------------------- | ------------------------------------------------------- |
| `Type.String()`                                                     | Text input                                              |
| `Type.String()` with `multiline: true`                              | Textarea (with template autocomplete)                   |
| `Type.Boolean()`                                                    | Toggle switch                                           |
| `Type.Number()` / `Type.Integer()`                                  | Number input                                            |
| `Type.Union([Type.Literal(...), ...])`                              | Select dropdown                                         |
| `Type.Array(Type.String())`                                         | Comma-separated text input ("tags")                     |
| `Type.Array(Type.String())` with `dynamicItems` or `availableItems` | Multiselect                                             |
| `Type.Array(Type.String({ multiline: true }))`                                           | One textarea per item, with add/remove                                                                                        |
| `Type.Array(Type.Number())`                                                              | Comma-separated number input                                                                                                  |
| `Type.Record(Type.String(), <primitive>)`                                                | Key/value rows                                                                                                                |
| `Type.Object({...})`                                                                     | Nested form                                                                                                                   |
| `Type.Array(Type.Object({...}))`                                                         | List of nested forms, with add/remove                                                                                         |
| `Type.Record(Type.String(), Type.Object({...}))`                                         | One card per key (key input + nested form)                                                                                    |
| `Type.Union([Type.Object({ type: Type.Literal("a"), ... }), ...])` (discriminated union) | Type select + the fields of the selected alternative; switching keeps fields that render the same way                         |
| `Type.Union([Type.String(), <object or array>, ...])` ("loose" union)                    | The string member's input (union annotations such as `multiline` apply); a structured value shows a hint to use the JSON view |
| Anything else                                                                            | Not supported in form — user is directed to the JSON view                                                                     |

String inputs get template autocomplete and serve as targets of the _Available data_ panel. Set `template: false` on a property that is never resolved as a template (e.g. an identifier such as `set-variables`' `name`) to turn both off for it.

**Template autocomplete** is automatically enabled on text and textarea fields. Typing `{{` opens a suggestion popup with available template expressions (trigger payload, step results, secrets, env vars).

#### Multiselect fields

When an array-of-string property declares `availableItems` (or a `dynamicItems` provider), the form renders a searchable multiselect rather than the free-form tags input. Its behavior:

- Selected values appear as removable chips; click a chip's ✕ (or press Backspace when the search box is empty) to remove the last one.
- Typing in the search box filters the dropdown with a case-insensitive substring match. Already-selected items are hidden from the list, and the dropdown is capped (50 options by default) to stay responsive with large item sets.
- The list is keyboard-navigable: Arrow Up/Down move the highlight, Enter selects the highlighted item, Alt+Arrow Down opens the dropdown, and Escape closes it. The control exposes ARIA combobox/listbox roles for screen readers.
- When no items are available (empty `availableItems` and no resolved `dynamicItems`), the control renders a disabled "No items available" state — unless `allowCustomItems` is set (see below).

The filtering logic lives in `frontend/src/lib/components/multiSelectFilter.ts` (`filterMultiSelectItems`), kept separate from `MultiSelect.svelte` so it can be unit-tested independently.

#### Custom values (`allowCustomItems`)

Add `allowCustomItems: true` to an array property to let users enter values that are not in `availableItems`. This turns the multiselect into a tag-style input with suggestions:

- Type a value and press Enter (when no suggestion is highlighted), or click the `Add "<value>"` row in the dropdown, to add it. Duplicate additions are ignored.
- The control stays enabled even when `availableItems` is empty, acting as a free-form tag input rather than showing the disabled "No items available" state.

Use it for fields that have a useful set of suggestions but should still accept arbitrary input (e.g. notification tags where common values map to emoji but any string is valid). Without it, a multiselect only permits values from the list.

#### Display labels (`itemLabels`)

Add an `itemLabels` map (item value → display text) to change what the dropdown and selected chips render **without** changing the value that is stored and passed to `execute`. Items missing from the map fall back to their raw value.

```typescript
Type.Array(Type.String({ minLength: 1 }), {
  title: "Tags",
  availableItems: ["warning", "skull"],
  allowCustomItems: true,
  // Shown in the editor as "⚠️ warning" / "💀 skull"; the stored value stays
  // "warning" / "skull". Emoji in source strings should use \u escapes.
  itemLabels: { warning: "\u26A0\uFE0F warning", skull: "\uD83D\uDC80 skull" },
});
```

Under the hood these annotations map onto props of the shared `MultiSelect` component (`frontend/src/lib/components/MultiSelect.svelte`): `allowCustomItems` → the `allowCustom` prop, and `itemLabels` → the `labelFor` prop (a `(item) => string | undefined` mapper that falls back to the raw value). Frontend features that use `MultiSelect` directly can set these props themselves.

### Example with Annotations

```typescript
import { Type } from "@sinclair/typebox";

const handler: StepTypeHandler = {
  schema: Type.Object({
    command: Type.String({
      title: "Command",
      multiline: true,
      minLength: 1,
      description: "Shell command to execute. Supports {{template}} expressions.",
    }),
    skills: Type.Optional(
      Type.Array(Type.String({ minLength: 1 }), {
        title: "Skills",
        description: "Skills to mount in the sandbox.",
        dynamicItems: "all-skill-names",
      }),
    ),
    failOnNonZero: Type.Optional(
      Type.Boolean({
        title: "Fail on Non-Zero Exit",
        description: "Throw an error if the command exits with a non-zero code.",
        default: true,
      }),
    ),
  }),
  label: "Sandbox Command",
  icon: "TerminalWindowIcon", // a StepIconName from the frontend icon registry
  async execute(stepDef, ctx) {
    /* ... */
  },
};
```

This renders as: a multiline textarea for the command (with template autocomplete), a multiselect for skills (populated from the `"all-skill-names"` provider), and a toggle for the fail flag (defaulting to on).

### Dynamic Schema Enrichment (Items and Defaults)

Step type config schemas support the same dynamic-enrichment mechanism as extension settings schemas. When the API serves step type metadata to the frontend, schema properties are enriched from named providers resolved at request time:

- **`dynamicItems: "<name>"`** on an array property replaces its `availableItems` (for multiselect/tags fields). The provider returns `string[]`.
- **`dynamicDefault: "<name>"`** on a scalar (string) property replaces its `default`. The provider returns a `string`; an empty string leaves the static `default` untouched. Use this to surface a runtime-discovered value (e.g. an auto-detected binary path) as an editable field default.

Register providers during `initialize()`:

```typescript
async initialize(ctx) {
  // Array items: make skill names available for multiselect fields
  ctx.dynamicItems.register("all-skill-names", () => ctx.skills.names());

  // Scalar default: prefill a discovered binary path (kept editable)
  const discovered = Bun.which("fpcalc") ?? "";
  ctx.dynamicItems.registerDefault("fpcalc-discovered", () => discovered);

  ctx.stepTypes.register("sandbox-exec", handler);
}
```

Any step type (from any extension) can reference these providers by name in its schema. Providers are global — one extension can register a provider that another extension's step type or settings schema references. If a provider is missing or throws, the property's existing static `availableItems` / `default` is preserved.

Providers are evaluated when the frontend fetches the extension list, so a dropdown that is already open in the workflow editor does not notice when the underlying data changes. Call `ctx.dynamicItems.invalidate()` after such a change; connected clients then refetch and show the current options. The `datatables` extension does this when a table is created or deleted:

```typescript
const store = new DataTableStore(ctx.db, {
  onChange: (event) => {
    if (event.created || event.deleted) ctx.dynamicItems.invalidate();
  },
});
```

## Step Type Error Handling

If the extension providing a step type is disabled or unloaded, workflows using that type will fail with a clear error logged to the job:

```text
Step type "excel" is not available. The extension providing this step type may be disabled or not installed.
```

## Constraints

- Step type names must be globally unique (one extension per type)
- Built-in types (`agent`, `if`, `case`, `iterator`, `aggregator`, `waitFor`, `humanTask`, `emit`; `BUILTIN_STEP_TYPES` in `shared/workflows.ts`) cannot be registered or overridden
- Step type names follow the same pattern as extension names: `^[a-z][a-z0-9-]*$`
- Disabling the providing extension makes the step type unavailable at runtime (workflows fail explicitly)
