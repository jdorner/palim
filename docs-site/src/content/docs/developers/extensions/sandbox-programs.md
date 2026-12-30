---
title: Sandbox Programs (Shell Commands)
description: Register shell commands the agent can invoke inside the bashkit sandbox, with subcommand routing, argument parsing, TypeBox validation, and the CommandContext API.
sidebar:
  label: Sandbox Programs
  order: 5
---

The agent's shell is a [bashkit](https://github.com/everruns/bashkit) sandboxed bash interpreter with a virtual filesystem. Extensions can register **sandbox programs** - shell commands the agent invokes by name (like `convert`, `skill`, or `present`) from within that sandbox. Each program is a plain function that receives the raw argument tokens and a `CommandContext`, and returns an `ExecResult` (`{ exitCode, stdout, stderr }`).

Sandbox programs are the shell-facing counterpart to [agent tools](/developers/extensions/tools-and-data/#registering-tools). A tool is a structured function the model calls through the tool-use protocol; a sandbox program is a command the model runs by writing a shell line. Use a program when the capability is naturally expressed as a CLI (file conversion, data queries, sending a message) and composes with pipes, redirects, and other shell built-ins.

## How Programs Reach the Sandbox

Programs are bundled with a skill and registered from that skill's `scripts/`. When a shell is created for the agent, only the programs belonging to the skills mounted in that shell are available - a program registered by skill `converter` is invisible unless `converter` is in the shell's skill list. This keeps the sandbox surface scoped to what a given run actually needs.

The layout mirrors the [Skills](/developers/extensions/tools-and-data/#skills) section:

```text
src/extensions/my-extension/
├── index.ts
└── skills/
    └── my-skill/
        ├── SKILL.md          # Skill definition (YAML frontmatter + instructions)
        └── scripts/
            └── my-command.ts  # Registers a sandbox program
```

A script module exports a `registerSkill(skillName, ctx)` function. The registry calls it during startup, passing a [`SkillScriptContext`](#skillscriptcontext). Call `ctx.registerProgram(name, handler, skillName)` to make the program available.

Every `.ts` file directly in `scripts/` (except `*.test.ts`) is loaded as an entry point and must export `registerSkill`; the loader warns about any that does not. Put shared helpers outside `scripts/`, for example at the extension root.

A minimal script:

```typescript
// scripts/my-command.ts
import { createCommand, type SkillScriptContext } from "@ext/sdk";

export async function registerSkill(skillName: string, ctx: SkillScriptContext) {
  const command = createCommand({
    name: "my-command",
    description: "Does something useful",
    subcommands: [
      {
        name: "list",
        description: "List items",
        handler: async (_ctx, _args) => {
          return { exitCode: 0, stdout: "item1\nitem2", stderr: "" };
        },
      },
    ],
  });

  ctx.registerProgram("my-command", command, skillName);
}
```

> **Always use `ctx.registerProgram()`, not the SDK's `registerProgram`.** Using the context method keeps scripts portable: they work regardless of where the file lives on disk. Built-in scripts co-located in the source tree can import from `@ext/sdk` (path aliases resolve there), but generated or externally-placed scripts (e.g. produced by the MCP bridge) must use `ctx.registerProgram()` since `@ext/sdk` won't resolve outside the source tree.

## Building a Command with `createCommand`

`createCommand` (from `@ext/sdk`) turns a declarative `CommandDef` into a handler suitable for `registerProgram`. It handles subcommand routing, argument parsing and validation, and auto-generated `--help` text, so a handler only sees already-validated input.

```typescript
import { Type } from "@sinclair/typebox";
import { createCommand } from "@ext/sdk";

const task = createCommand({
  name: "task",
  description: "Manage tasks",
  subcommands: [
    {
      name: "add",
      description: "Add a task",
      args: [{ name: "text", description: "Task description" }],
      handler: async (_ctx, args) => {
        const text = args.get("text");
        // ...persist the task...
        return { exitCode: 0, stdout: `Added: ${text}`, stderr: "" };
      },
    },
    {
      name: "remove",
      description: "Remove a task by line number",
      schema: Type.Object({
        line: Type.Number({ minimum: 1, description: "Line number (1-based)" }),
      }),
      handler: async (_ctx, args) => {
        const { line } = args.validated<{ line: number }>()!;
        // `line` is already a number, validated to be >= 1
        return { exitCode: 0, stdout: `Removed line ${line}`, stderr: "" };
      },
    },
  ],
});
```

`createCommand` provides these behaviors automatically:

- **Subcommand routing.** `args[0]` selects the subcommand. Unknown subcommands return exit code 1 with the top-level help.
- **Help generation.** Running the program with no subcommand, `--help`, or `-h` prints the command help; `<subcommand> --help` prints subcommand-specific usage, including arguments and options.
- **Validation before the handler.** Missing required arguments or options, and schema-validation failures, return an `ExecResult` error (exit code 1) with a usage string - the handler never runs.

### `CommandDef` and `SubcommandDef`

| Field         | Type              | Description                                            |
| ------------- | ----------------- | ------------------------------------------------------ |
| `name`        | `string`          | Program name (e.g. `"task"`). Used in help/usage text. |
| `description` | `string?`         | Shown in the top-level help.                           |
| `subcommands` | `SubcommandDef[]` | The subcommands this program exposes.                  |

Each `SubcommandDef`:

| Field         | Type                                 | Description                                                                                              |
| ------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `name`        | `string`                             | Subcommand name (e.g. `"add"`, `"list"`).                                                                |
| `description` | `string?`                            | Shown in help text.                                                                                      |
| `args`        | `ArgDef[]?`                          | Positional argument definitions, in order (simple validation).                                           |
| `options`     | `OptionDef[]?`                       | Named option/flag definitions (`--header`, `-v`, ...).                                                   |
| `schema`      | `TObject?`                           | TypeBox schema for positional args with coercion and constraint checking. Takes the place of `args`.     |
| `handler`     | `(ctx, args) => Promise<ExecResult>` | The execution logic. Receives the [`CommandContext`](#commandcontext) and a [`ParsedArgs`](#parsedargs). |

### Positional arguments: `args` vs `schema`

There are two ways to declare positional arguments. Use whichever fits.

**`args` (simple).** An ordered list of `ArgDef` (`{ name, required?, description? }`). Values are strings, read via `args.get(name)`. The **last** arg absorbs all remaining tokens joined with spaces, which is handy for free-text trailing arguments (e.g. a search query). `required` defaults to `true`.

```typescript
{
  name: "search",
  args: [{ name: "query", description: "Search terms" }],
  handler: async (_ctx, args) => {
    const query = args.get("query"); // joins all trailing tokens
    return { exitCode: 0, stdout: runSearch(query), stderr: "" };
  },
}
```

**`schema` (TypeBox).** Positional args are mapped to the schema's properties **in declaration order**, coerced to the declared types (`Value.Convert`), then validated (`Value.Check`). Access the typed result via `args.validated<T>()`. Use `Type.Optional(...)` for optional args, and put a `description` on each property for the generated help. On validation failure the subcommand returns an error `ExecResult` with formatted diagnostics; the handler is not called.

```typescript
{
  name: "resize",
  schema: Type.Object({
    width: Type.Number({ minimum: 1, description: "Target width in pixels" }),
    height: Type.Number({ minimum: 1, description: "Target height in pixels" }),
    mode: Type.Optional(Type.Union([Type.Literal("fit"), Type.Literal("fill")])),
  }),
  handler: async (_ctx, args) => {
    const { width, height, mode } = args.validated<{
      width: number; height: number; mode?: "fit" | "fill";
    }>()!;
    // width/height are numbers; mode is a validated literal or undefined
    return { exitCode: 0, stdout: `${width}x${height} ${mode ?? "fit"}`, stderr: "" };
  },
}
```

### Named options: `OptionDef`

Options are extracted from the raw arguments **before** positional parsing, so they can appear anywhere in the command line. Supported forms: `--name value`, `--name=value`, `--flag` (boolean), `-n value`, `-n=value`, and `--` to stop option parsing (everything after is positional). Unknown options fall through as positional tokens.

| Field          | Type       | Description                                                                                |
| -------------- | ---------- | ------------------------------------------------------------------------------------------ |
| `name`         | `string`   | Long name without dashes (`"header"` -> `--header`).                                       |
| `short`        | `string?`  | Single-character alias (`"H"` -> `-H`).                                                    |
| `description`  | `string?`  | Shown in help text.                                                                        |
| `boolean`      | `boolean?` | Flag with no value. Read via `args.flag(name)`. Defaults to `false`.                       |
| `multiple`     | `boolean?` | Repeatable; all values collected. Read via `args.options(name)`. Defaults to `false`.      |
| `defaultValue` | `string?`  | Applied when the option is not provided.                                                   |
| `required`     | `boolean?` | If `true`, a missing option returns an error before the handler runs. Defaults to `false`. |

```typescript
{
  name: "fetch",
  description: "Fetch a URL",
  args: [{ name: "url", description: "URL to fetch" }],
  options: [
    { name: "header", short: "H", description: "Extra header", multiple: true },
    { name: "timeout", description: "Timeout in ms", defaultValue: "30000" },
    { name: "verbose", short: "v", description: "Verbose output", boolean: true },
  ],
  handler: async (_ctx, args) => {
    const url = args.get("url");
    const headers = args.options("header"); // string[]
    const timeout = Number(args.option("timeout")); // "30000" default applied
    const verbose = args.flag("verbose"); // boolean
    // ...
    return { exitCode: 0, stdout: "", stderr: "" };
  },
}
```

## `ParsedArgs`

The second handler parameter. All accessors are safe to call for absent values.

| Method                | Returns          | Description                                                                                         |
| --------------------- | ---------------- | --------------------------------------------------------------------------------------------------- |
| `args.get(name)`      | `string`         | Positional argument value (empty string if missing).                                                |
| `args.option(name)`   | `string`         | Single option value (empty string if not provided).                                                 |
| `args.options(name)`  | `string[]`       | All values for a `multiple: true` option.                                                           |
| `args.flag(name)`     | `boolean`        | Whether a `boolean: true` flag was set.                                                             |
| `args.validated<T>()` | `T \| undefined` | The TypeBox-validated, type-coerced object. Only populated when the subcommand declares a `schema`. |

## `CommandContext`

The first handler parameter (`CommandContext` from `@ext/sdk` or `@ext/types`). It exposes the sandbox environment:

| Field       | Type                  | Description                                                                                                                                                                                                                                                                                                                                     |
| ----------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.fs`    | `SandboxFs`           | Filesystem scoped to the sandbox. Async, Node-fs-like API: `readFile`, `readFileBuffer`, `writeFile` (string or `Uint8Array`), `mkdir`, `readdir`, `stat`, `exists`, `rm`, `resolvePath`. Same filesystem the agent sees. Binary content works in the work directory; in-memory paths outside the mounts (such as `/tmp`) hold UTF-8 text only. |
| `ctx.cwd`   | `string`              | Current working directory inside the sandbox (the work directory is mounted at `/home/user/work`). Resolve relative paths with `ctx.fs.resolvePath(ctx.cwd, relativePath)`.                                                                                                                                                                     |
| `ctx.env`   | `Map<string, string>` | Environment variables. Read with `ctx.env.get("NAME")`. Palim sets `PALIM_SESSION_ID` and `PALIM_PUSH_URL` when a session is attached.                                                                                                                                                                                                          |
| `ctx.stdin` | `string`              | Piped or redirected input as text, `""` when there is none.                                                                                                                                                                                                                                                                                     |

The shell passes stdin as UTF-8 text: binary input arrives with invalid byte sequences replaced by U+FFFD. Programs that accept binary data (images, PDFs) should take a file path and read it with `ctx.fs.readFileBuffer()` instead.

Reading and writing files goes through `ctx.fs`, which keeps access scoped to the sandbox:

```typescript
// Read an input file relative to the current directory
const content = await ctx.fs.readFile(ctx.fs.resolvePath(ctx.cwd, "data/input.txt"));

// Write output back into the work directory
await ctx.fs.writeFile(ctx.fs.resolvePath(ctx.cwd, "outbox/result.md"), output);
```

## `ExecResult`

Every handler returns an `ExecResult`:

| Field      | Type     | Description                                                                                                                                                   |
| ---------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exitCode` | `number` | `0` for success, non-zero for failure. The shell sees any non-zero code as exit code `1`, with the program's `stdout` and `stderr` written to standard error. |
| `stdout`   | `string` | Standard output. What the agent reads back (and what pipes to the next command).                                                                              |
| `stderr`   | `string` | Standard error. Use for error messages and diagnostics. Only shown when `exitCode` is non-zero.                                                               |

Return errors as data rather than throwing: set a non-zero `exitCode` and put a clear message in `stderr`. For common failure modes, the SDK provides `formatHttpError(response)` (turns a failed `Response` into an `ExecResult`) and `formatFetchError(error)` (turns a network error into a friendly string).

```typescript
import { formatFetchError, formatHttpError } from "@ext/sdk";

try {
  const resp = await ctx.fetch(`${ctx.baseUrl}/convert`, { method: "POST", body });
  if (!resp.ok) {
    return formatHttpError(resp); // { exitCode: 1, stdout: "", stderr: "Error: HTTP 500 - ..." }
  }
  const { markdown } = (await resp.json()) as { markdown: string };
  return { exitCode: 0, stdout: markdown, stderr: "" };
} catch (error) {
  return { exitCode: 1, stdout: "", stderr: formatFetchError(error as Error) };
}
```

## `SkillScriptContext`

Passed to `registerSkill(skillName, ctx)`. It provides pre-built URLs and an authenticated fetch so scripts never import host/port config directly.

| Property              | Type                                 | Description                                                                                                                                                                                                                                                                                                                                    |
| --------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctx.baseUrl`         | `string`                             | Fully-qualified base URL for this extension's routes (e.g. `http://localhost:3000/ext/my-extension`).                                                                                                                                                                                                                                          |
| `ctx.serverUrl`       | `string`                             | Server origin without a trailing slash.                                                                                                                                                                                                                                                                                                        |
| `ctx.extensionsDir`   | `string`                             | Absolute path to the extensions directory.                                                                                                                                                                                                                                                                                                     |
| `ctx.fetch`           | `typeof fetch`                       | Identity-bound fetch. Local requests authenticate as the user who started the chat or agent job (in workflow steps as the built-in `system:workflows` account) and are limited to the owning extension's routes (`ctx.baseUrl/*`); other local paths return `403`. External URLs pass through unchanged, without a token. See [API Security Model](/reference/api-security-model/#internal-calls). |
| `ctx.registerProgram` | `(name, handler, skillName) => void` | Registers a sandbox program. Prefer this over importing `registerProgram` from the SDK.                                                                                                                                                                                                                                                        |

## Worked Example

A program that calls its own extension's HTTP route, supports both a `--file` option and piped stdin, and writes output back into the sandbox filesystem:

```typescript
// scripts/summarize.ts
import {
  type CommandContext,
  type ExecResult,
  formatFetchError,
  formatHttpError,
  type SkillScriptContext,
} from "@ext/sdk";

/** Builds the handler. Exported so it can be unit-tested with an injected base URL. */
export function buildSummarizeCommand(scriptCtx: SkillScriptContext) {
  return async (args: string[], ctx: CommandContext): Promise<ExecResult> => {
    // Minimal manual parsing: --file <path> | --output <path>, else stdin
    let filePath = "";
    let outputPath = "";
    for (let i = 0; i < args.length; i++) {
      const token = args[i]!;
      if (token === "--file" || token === "-f") filePath = args[++i] ?? "";
      else if (token === "--output" || token === "-o") outputPath = args[++i] ?? "";
    }

    let input: string;
    if (filePath) {
      input = await ctx.fs.readFile(ctx.fs.resolvePath(ctx.cwd, filePath));
    } else if (ctx.stdin) {
      input = ctx.stdin;
    } else {
      return { exitCode: 1, stdout: "", stderr: "Error: provide --file <path> or pipe text via stdin" };
    }

    try {
      const resp = await scriptCtx.fetch(`${scriptCtx.baseUrl}/summarize`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: input }),
      });
      if (!resp.ok) return formatHttpError(resp);

      const { summary } = (await resp.json()) as { summary: string };
      if (outputPath) {
        await ctx.fs.writeFile(ctx.fs.resolvePath(ctx.cwd, outputPath), summary);
        return { exitCode: 0, stdout: `Summary written to ${outputPath}`, stderr: "" };
      }
      return { exitCode: 0, stdout: summary, stderr: "" };
    } catch (error) {
      return { exitCode: 1, stdout: "", stderr: formatFetchError(error as Error) };
    }
  };
}

/** Registration entry point called by the registry. */
export async function registerSkill(skillName: string, ctx: SkillScriptContext) {
  ctx.registerProgram("summarize", buildSummarizeCommand(ctx), skillName);
}
```

Splitting the builder (`buildSummarizeCommand`) from `registerSkill` lets you unit-test the handler by injecting a fake `SkillScriptContext` (base URL + `fetch`) without booting the extension system. For the `CommandContext`, pass `{ fs: new MemoryFs(), cwd: "/home/user/work", env: new Map(), stdin: "" }` (`MemoryFs` is exported from `@ext/sdk`).

## Related

- [Tools, Sub-Agents & Data](/developers/extensions/tools-and-data/) - agent tools, sub-agents, persistence, and bundling skills.
- [Custom Workflow Step Types](/developers/extensions/workflow-step-types/) - the `sandbox-exec` style workflow step is a different concept (a deterministic workflow node), though it also runs shell commands.
- [ExtensionContext API](/developers/extensions/extension-context/) - the full context API available in `initialize()`.
