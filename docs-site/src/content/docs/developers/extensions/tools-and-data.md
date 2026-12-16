---
title: Tools, Sub-Agents & Data
description: Register agent tools, run sub-agents inline, persist data with Drizzle, and bundle skills with your extension.
sidebar:
  label: Tools, Sub-Agents & Data
  order: 4
---

## Registering Tools

Tools extend the agent's capabilities. They follow the `AgentTool` interface from `pi-agent-core` with TypeBox parameter schemas.

```typescript
import { Type } from "@sinclair/typebox";
import type { Extension } from "@ext/types";

const extension: Extension = {
  manifest: { name: "weather", version: "1.0.0" },

  async initialize(ctx) {
    ctx.tools.register({
      name: "get_weather",
      description: "Get current weather for a city",
      parameters: Type.Object({
        city: Type.String({ minLength: 1, description: "City name" }),
      }),
      async execute(_toolCallId, params) {
        const apiKey = ctx.config.get("API_KEY");
        const res = await fetch(`https://api.example.com/weather?q=${params.city}&key=${apiKey}`);
        const data = await res.json();
        return {
          content: [{ type: "text", text: JSON.stringify(data) }],
          details: { city: params.city },
        };
      },
    });
  },

  async shutdown() {},
};

export default extension;
```

Tool names must be unique across all extensions and core tools.

## Running Sub-Agents

Extensions that need to run an LLM agent as part of their work use `ctx.agent.run()`. The core handles model selection, API key injection, and shell creation - the extension just provides the prompt and configuration.

```typescript
import type { Extension, QueueJob } from "@ext/types";

interface AnalysisJob {
  text: string;
}

const extension: Extension = {
  manifest: { name: "analyzer", version: "1.0.0" },

  async initialize(ctx) {
    ctx.queues.create<AnalysisJob>("work", async (job: QueueJob<AnalysisJob>) => {
      const result = await ctx.agent.run(job, {
        systemPrompt: "Analyze the provided text and summarize key points.",
        tools: ["write_file"], // tool names - core resolves them
        skills: ["task-list"], // skill names - core builds the shell
        // thinkingLevel: "high", // optional: omit it to use the reasoning level set in Settings > Models
        sessionId: "session-id", // session for conversation context
      });

      await job.log(`Analysis complete: ${result.answer.slice(0, 100)}...`);
    });
  },

  async shutdown() {},
};

export default extension;
```

### Cancellation

Cancelling a running job (the Job Queues page, the chat's stop button, or a failing workflow run) aborts `job.signal`. `ctx.agent.run` watches it: it aborts the LLM request, logs the reason (e.g. `Cancelled by alice`), and throws it, so the job ends `failed` and nothing is appended to the session. Let that error propagate. A processor that does other long work (`fetch`, subprocesses) should pass `job.signal` on or check it, and throw `job.signal.reason` once it is aborted. Code that waits for a job on another queue (as the `convert` step waits for its conversion job) should cancel that job with `cancelJob` when its own signal aborts; otherwise the other job keeps running.

For fire-and-forget agent jobs, use `ctx.agent.enqueue()`. Supply the optional
`intent` when the sub-agent needs a non-default model selection (for example,
a vision-oriented job); omit it for the normal agent intent:

```typescript
const jobId = await ctx.agent.enqueue("process-message", {
  context: { source: "my-extension", id: "123" },
  sessionId: "session-id",
  intent: "vision",
});
```

Data Tables is a built-in optional extension that demonstrates both patterns:
it supplies a `datatable` sandbox command and six deterministic workflow step
types over typed JSON-row tables. See [Data Tables](/extensions/datatables/).

## Database Access

Extensions that need persistence use `ctx.db` to access the shared Drizzle instance. Define your own table schema with the `ext_{extensionName}_` prefix:

```typescript
// my-extension/schema.ts
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const myRecords = sqliteTable("ext_my_extension_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  createdAt: integer("created_at").notNull(),
});
```

```typescript
// my-extension/index.ts
import type { Extension } from "@ext/types";
import { myRecords } from "./schema";

const extension: Extension = {
  manifest: { name: "my-extension", version: "1.0.0" },

  async initialize(ctx) {
    const db = ctx.db;

    // Query your own tables using full Drizzle API
    const all = db.select().from(myRecords).all();
    db.insert(myRecords).values({ name: "test", createdAt: Date.now() }).run();
  },

  async shutdown() {},
};

export default extension;
```

Table naming convention: `ext_{extensionName}_{tableName}`. This prevents collisions between extensions and core tables.

## Skills

Extensions can bundle agent skills by placing them in a `skills/` subdirectory:

```text
src/extensions/my-extension/
├── index.ts
└── skills/
    └── my-skill/
        ├── SKILL.md          # Skill definition (YAML frontmatter + instructions)
        └── scripts/
            └── my-command.ts  # Registers a sandbox program
```

A skill's `SKILL.md` gives the agent instructions and context. The optional `scripts/` directory registers **sandbox programs** - shell commands the agent can invoke by name from within the sandbox (like `convert`). Each script exports a `registerSkill(skillName, ctx)` function that calls `ctx.registerProgram()`:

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
        handler: async () => ({ exitCode: 0, stdout: "item1\nitem2", stderr: "" }),
      },
    ],
  });

  ctx.registerProgram("my-command", command, skillName);
}
```

See [Sandbox Programs](/developers/extensions/sandbox-programs/) for the full command-authoring reference: `createCommand`, argument parsing and TypeBox validation, the `CommandContext` and `SkillScriptContext` APIs, `ExecResult`, and stdin/filesystem handling.
