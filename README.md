# Palim

![Palim](docs/media/palim_logo.png)

> "_All they need is ~~tools~~ shell commands!_"

An AI agent that turns chats into workflows. It runs on your machine, talks to a local LLM (or any OpenAI-compatible endpoint), and gets things done - from chat conversations and scheduled tasks to file processing and Telegram integration.

Palim runs an LLM-powered agent inside a sandboxed shell. Instead of implementing custom tool functions for every capability, the agent interacts with its environment through shell commands.

You define a working directory where the agent has full read/write access. This directory is mounted into a virtual filesystem powered by just-bash. Extensions and skills expose their functionality as shell programs, keeping the interface uniform and composable.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Documentation:** [jdorner.github.io/palim](https://jdorner.github.io/palim/)

<img src="docs/media/screen.png" width="60%">

## Table of Contents

- [Quick Start](#quick-start)
- [Highlights](#highlights)
- [Scope](#scope)
- [Extensions](#extensions)
- [Configuration](#configuration)
  - [Environment Variables](#environment-variables)
  - [Secrets](#secrets)
  - [Connections](#connections)
- [Current State](#current-state)
- [Development](#development)
- [Production](#production)
- [Docker / Podman](#docker--podman)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Contributing](#contributing)
- [License](#license)

## Quick Start

**Prerequisites:** [Bun >=1.4.3 and <1.6.0](https://bun.sh/) and any OpenAI-compatible LLM endpoint.

```bash
bun install        # Install dependencies
bun run setup      # Interactive first-time configuration
bun run start      # Start Palim
```

The setup script creates your `.env`, asks for your LLM endpoint and API key, generates the admin password, and builds the frontend and portal. The admin credentials are printed at the end - once running, open `http://localhost:3000` and log in with them.

After first start, check Settings > Extensions in the web UI to enable the capabilities you want (optional extensions are disabled by default).

## Highlights

- **Conversational AI** - Multi-turn sessions with streamed responses and persistent chat history
- **Local LLM support** - Use any inference engine with an OpenAI-compatible API (llama.cpp, llama-swap, vLLM, etc.)
- **Workflows** - DAG pipelines in JSON5 with parallel steps, joins, branching, per-item loops, signals, and `{{...}}` template expressions. Build them in the visual editor or describe them in chat and let the agent write them
- **Extension system** - 18 built-in extensions covering webhooks, scheduling, Telegram, workflows, data tables, wiki, MCP in both directions, ntfy notifications, and more. Extensions can add their own Svelte pages to the web UI, and external extensions can be installed from git repositories
- **Connections** - Set up access to outside services once (HTTP APIs, OAuth2 accounts at Google, Microsoft, GitHub, mail accounts) and refer to them by name in workflows and MCP servers; credentials stay in the encrypted vault
- **Sandboxed execution** - The agent's shell runs inside a virtual filesystem where only `AGENT_WORK_DIR` is mounted - file operations are real, but the agent cannot access anything outside that directory
- **Multi-user** - Per-user logins with role-based permissions; agent jobs run as the user who started them
- **Web UI in English and German**

## Scope

- **Local-first AI** - Designed and tested around local LLMs (e.g. via llama.cpp or llama-swap proxy), though any OpenAI-compatible endpoint works
- **Shell-driven actions** - Every non-trivial operation is exposed as a shell command inside the sandboxed workspace, giving the LLM full autonomy to interact with the system
- **No direct secret access** - Secrets are not visible to agents. Extensions and shell commands handle credentials on its behalf. (Note: secrets may still appear in job logs if extensions log them.)
- **System and information integration** - Palim is not intended to be a software development agent. While it can technically do this, its main focus is integrating systems, automating workflows, and managing information

## Extensions

Palim ships with 18 built-in extensions (13 optional, 5 core):

| Extension        | Type     | Purpose                                                                                                                                          |
| ---------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `filewatcher`    | Core     | Configurable directory watchers that emit events on file changes                                                                                 |
| `scheduler`      | Core     | Cron and interval-based job scheduling with persistence                                                                                          |
| `webhooks`       | Core     | Authenticated HTTP endpoints for receiving external service events                                                                               |
| `workflows`      | Core     | DAG job pipelines defined in JSON5 (parallel steps, joins, control flow, `{{...}}` template expressions with function calls)                     |
| `core-wf-steps`  | Core     | Built-in workflow step types (HTTP request, fail, noop, chunk, set-variables, start-workflow)                                                    |
| `converter`      | Optional | Converts files (PDFs, images) to markdown via vision LLM                                                                                         |
| `datatables`     | Optional | Typed data tables with CSV/Excel import and export, a UI page, workflow step types, and a `datatable` agent command                              |
| `error-analyzer` | Optional | Deprecated, replaced by `error-workflow`: automatic failure analysis and error reporting for jobs and workflows                                  |
| `error-workflow` | Optional | Starts workflows with the trigger Job failed for every failed job or workflow step                                                               |
| `extension-hub`  | Optional | Install, update, and remove external extensions from git repositories                                                                            |
| `mcp`            | Optional | Bridges MCP (Model Context Protocol) servers into the skill system; http/sse servers can use a connection (bearer, basic, API key, or OAuth 2.1) |
| `mcp-server`     | Optional | Offers Palim's workflows to MCP clients such as Claude Code: list, start, follow, and resume runs                                                |
| `email`          | Optional | Notifies people by e-mail about the human tasks assigned to them                                                                                 |
| `ntfy`           | Optional | Sends push notifications via ntfy.sh, exposed as a workflow step type                                                                            |
| `steering`       | Optional | Injects additional system prompt text to steer agent behavior                                                                                    |
| `telegram`       | Optional | Telegram bot integration                                                                                                                         |
| `web-fetch`      | Optional | Fetch and read webpages (replacement for curl, wget, etc.)                                                                                       |
| `wiki`           | Optional | Agent skill for reading and writing wiki pages                                                                                                   |

Core extensions cannot be deactivated. Optional extensions are disabled by default on first setup - enable the ones you need in the web UI under Settings > Extensions.

Per-extension documentation lives in [the extension pages](docs-site/src/content/docs/extensions/). For writing your own extensions, see [Writing Extensions](docs-site/src/content/docs/developers/extensions/).

The `humanTask` workflow step and `/portal/` are experimental and disabled by default. Set `HITL_ENABLED=true` and restart Palim to enable them; see [Portal](docs-site/src/content/docs/guide/portal.md).

## Configuration

### Environment Variables

| Variable                 | Purpose                                                                                                  | Default                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------- |
| `OPENAI_API_KEY`         | LLM provider API key                                                                                     | -                           |
| `OPENAI_API_BASE_URL`    | LLM endpoint base URL                                                                                    | `http://localhost:11434/v1` |
| `OPENAI_DEFAULT_MODEL`   | LLM default model                                                                                        | -                           |
| `AGENT_WORK_DIR`         | Agent working directory (mounted into the sandbox; must not contain the project or `DATA_DIR`)           | `.work/`                    |
| `WEB_SCHEME`             | URL scheme (`http` or `https`)                                                                           | `http`                      |
| `WEB_HOST`               | Web server bind address                                                                                  | `localhost`                 |
| `WEB_PORT`               | Web server port                                                                                          | `3000`                      |
| `WEB_PUBLIC_URL`         | Public operator UI origin used by `{{run.baseUrl}}`, `{{run.url}}`, and OAuth2 redirects of connections  | - (server origin)           |
| `TRUSTED_PROXIES`        | Comma-separated IPs/CIDRs of reverse proxies whose `X-Forwarded-For` header is trusted                   | - (header ignored)          |
| `WORKFLOW_ENV_ALLOWLIST` | Comma-separated additions to the safe workflow `env` namespace                                           | -                           |
| `WORKFLOW_TIMEZONE`      | Default time zone of the workflow template date functions (IANA name, e.g. `Europe/Berlin`)              | - (server time zone)        |
| `AUTH_ADMIN_USER`        | Username of the admin account seeded on first boot                                                       | `admin`                     |
| `AUTH_ADMIN_PASSWORD`    | Password for the seeded admin (empty = generate a one-time password and log it once)                     | -                           |
| `AUTH_SESSION_TTL_MS`    | Login token lifetime in ms                                                                               | `604800000` (7 days)        |
| `HITL_ENABLED`           | Enable the experimental human-task/portal feature                                                        | `false`                     |
| `PORTAL_PUBLIC_URL`      | Public URL of the [portal](docs-site/src/content/docs/guide/portal.md)                                   | -                           |
| `DATA_DIR`               | Directory for databases, generated content, and external extensions (must not overlap `AGENT_WORK_DIR`)  | `<project>/.palim/`         |
| `SECRETS_MASTER_KEY`     | Derivation key for SecretVault encryption                                                                | -                           |
| `DEBUG`                  | Debug log filter (e.g. `DEBUG=*` shows all logs)                                                         | -                           |
| `NODE_ENV`               | `development` (exactly) allows public webhooks without auth and turns off rate limits; dev machines only | - (production)              |

Extensions read their own settings from `EXT_<NAME>_<KEY>` variables; see [`.env.example`](.env.example) and the per-extension docs.

### Secrets

Palim reads secrets (API keys, tokens) from environment variables. Set them in your `.env` file and you're done.

For runtime secrets used by extensions and workflows, Palim provides a SQLite-backed encrypted vault (AES-256-GCM) with per-row ACL and audit logging. Extensions access secrets via `ctx.secrets.get(key)` / `ctx.secrets.set(key, value)`, and workflows use `{{secret.KEY_NAME}}` template syntax. The vault requires `SECRETS_MASTER_KEY` (or derivation from `.env.keys`) for encryption. For production deployments with encrypted environment files, Palim optionally supports [dotenvx](https://dotenvx.com) - this activates automatically when a `.env.keys` file is present. See [Secrets Management](docs-site/src/content/docs/reference/secrets.md) for the full secrets architecture and [API Security Model](docs-site/src/content/docs/reference/api-security-model.md) for the API authentication model.

For **non-sensitive** shared configuration, Palim also has a plaintext global variable store (no encryption, no ACL) managed in the web UI. Workflows reference these via `{{var.KEY_NAME}}` template syntax.

### Connections

A connection is a named, reusable set of access data for an outside service: an HTTP API (token, user name and password, or API key), an OAuth2 account at Google, Microsoft, GitHub, or a custom provider, or a mail account (IMAP or POP3, optionally SMTP). Set connections up once on the **Connections** page, test them there, and refer to them by name, e.g. in the HTTP request workflow step or as the sign-in of an MCP server. Their secrets and OAuth2 tokens live in the encrypted vault. See [Connections](docs-site/src/content/docs/reference/connections.md).

## Current State

- **Local LLMs** - Tested with models in the 20B-35B parameter range (Qwen 3.6, Gemma 4, gpt-oss). Smaller models (like Qwen 3.6 4B) work but may struggle with complex multi-turn tasks. A reasoning level other than off is recommended for most models; set it per intent next to the model in Settings.
- **Extensions** - Functional with a stable SDK (`src/extensions/sdk.ts`). The API surface is still evolving.
- **Workflows** - DAG-based engine with parallel fan-out, join barriers, control flow (`if`, `case`), per-item loops (`iterator`/`aggregator`), and signals (`waitFor`, `emit`). Agent steps can return structured output via an `outputSchema`. String fields support `{{...}}` template expressions with composable built-in function calls (e.g. `{{ jsonEscape(stripDataUri(image.dataUrl)) }}`). The chat agent can design workflows conversationally (`workflow-design` skill) and start, inspect, and wait for runs via the `workflow` command. Visual DAG editing in the web UI is functional but still being refined.
- **Human tasks and portal** - Experimental (`HITL_ENABLED=true`): workflows can ask people for approvals or input in a separate end-user [portal](docs-site/src/content/docs/guide/portal.md).

## Development

Available `bun run` commands:

```bash
bun run dev                      # Backend with file watching
cd frontend && bun run dev       # Frontend dev server (Vite HMR)
cd portal && bun run dev         # Portal dev server (port 5174)
bun run check                    # Lint and format (Biome)
bunx tsc --noEmit                # Type check (never pass file arguments)
bun run test                     # Backend tests only (src/ and shared/)
bun run verify                   # Everything CI checks: lint, tsc, backend tests, svelte-check + tests in frontend/ and portal/
bun run ci:local                 # The real CI workflow in Docker via act (clean env, pinned Bun)
bun run cli                      # Interactive sandbox shell (just-bash)
bun run eval:workflows           # Workflow design eval against the configured LLM
bun run reset-admin [username]   # Break-glass: re-enable user, grant admin, print new password
bun run backup                   # Back up databases, extensions and workflows (never the vault key)
bun run restore <backup>         # Restore a backup; Palim must be stopped
```

Run `bun run verify` before pushing; it is also the pre-push hook (installed by `bun install`).

`bun run dev` starts the backend with auto-restart on file changes. `bun run start` runs without watching (for production-like usage). Changes to an extension's `.svelte` files need a rebuild: toggle the extension off and on in the web UI (core extensions need a restart).

`bun run eval:workflows` lets the chat agent write workflows for a set of scenarios and prints the checks as a table (options: `--runs`, `--scenario`, `--model`).

`bun run cli` logs in to the running Palim server first, so programs that call the API (e.g. `datatable`) run as that user. It prompts for username and password, or reads `PALIM_USER` / `PALIM_PASSWORD` (required when stdin is not a terminal). If the login fails or the server is down, the shell starts unauthenticated.

<details>
<summary>Remote access during development</summary>

To access the Vite dev server from another machine on your network:

```bash
cd frontend && bunx vite --host 0.0.0.0
```

</details>

## Production

Build the frontend and run the backend:

```bash
bun install --frozen-lockfile
cd frontend && bun install --frozen-lockfile && bun run build && cd ..
cd portal && bun install --frozen-lockfile && bun run build && cd ..
bun run start
```

The portal build is needed only to serve the optional HITL portal, but `bun run setup` includes it.

Recommendations:

- Set `AUTH_ADMIN_PASSWORD` before first boot (or note the generated one-time password in the log) and change it after logging in. All API and WebSocket endpoints require a user login; see [API Security Model](docs-site/src/content/docs/reference/api-security-model.md) for the full security model
- If you lose admin access, run `bun run reset-admin [username]` on the host
- Use a reverse proxy (nginx, Caddy) for TLS termination
- Back up regularly with `bun run backup`, and save `.env` / `.env.keys` and the work directory yourself: backups contain neither the vault key, without which secrets are lost, nor your files. See [Backup and Restore](docs-site/src/content/docs/reference/backup.md)

## Docker / Podman

A multi-stage [Dockerfile](Dockerfile) and [`docker-compose.yml`](docker-compose.yml) are provided for containerized deployment. Works with both Docker and Podman. The Compose setup persists the workspace and default `DATA_DIR`.

```bash
bun run setup          # Create .env (if you haven't already)
docker build -t palim .
docker compose up
```

See [Docker / Podman](docs-site/src/content/docs/reference/docker.md) for networking setup, local LLM connectivity, volumes, and Podman-specific notes.

## Architecture

```text
src/
├── app/           # Bootstrap and lifecycle orchestration
├── config.ts      # Centralized env-based config
├── db/            # Drizzle ORM + SQLite (schema, migrations, config store)
├── session/       # Conversation session persistence
├── jobs/          # Job queue definitions (agent, chat) and job logs
├── queue/         # ManagedQueue abstraction over bunqueue
├── present/       # Chat cards: card type registry and the sandbox program `present`
├── web/           # Elysia HTTP server, WebSocket, REST routes, extension router
├── extensions/    # Plugin system (18 built-in extensions: 13 optional, 5 core)
│   ├── engine/    # Registry, discovery, lifecycle, UI builder, watcher
│   └── core/      # Non-deactivatable infrastructure extensions
├── auth/          # Users, roles, permissions (RBAC), identity API
├── secrets/       # Encrypted vault, ACL, audit logging
├── variables/     # Plaintext global variable store (no ACL, no encryption)
├── connections/   # Connections to outside services: types (http, OAuth2, mail), service, vault scope
├── hitl/          # Human task service (experimental)
├── portal/        # Portal workflow launchers (experimental)
├── skills/        # Skill loading and YAML frontmatter parsing
├── tools/         # Agent tools (file ops, sandbox shell)
├── eval/          # Workflow design eval
└── utils/         # Shared utilities (logging, validation, commands)

shared/            # Types and pure helpers shared between backend and frontend
frontend/          # Operator web UI (Svelte 5 + Vite 8 + Tailwind CSS 4)
portal/            # End-user portal for human tasks (separate package)
drizzle/           # Database migrations
.work/             # Default AGENT_WORK_DIR - the agent's workspace (tasks, inbox, wiki, workflows)
```

For implementation internals (workflow engine, signals, human tasks, template expressions, extension UI build, i18n, auth), see [ARCHITECTURE.md](ARCHITECTURE.md). UI design rules are in [DESIGN.md](DESIGN.md).

Key architectural decisions:

- **Sandboxed workspace** - Commands run inside a [just-bash](https://github.com/vercel-labs/just-bash) virtual filesystem. The directory configured via `AGENT_WORK_DIR` is mounted into this sandbox, giving the agent full access to that directory while isolating it from the rest of the host filesystem
- **Job queues** - SQLite-backed via [bunqueue](https://bunqueue.dev/) with stall detection and persistent logging
- **Extensions** - Discovered at runtime, dependency-resolved via topological sort, each receiving a scoped context
- **Skills** - Markdown files with YAML frontmatter; the agent reads them at runtime via `skill read <name>` in the sandbox shell
- **Sessions** - Persisted multi-turn conversations in SQLite with source tracking (chat, telegram, scheduler)

## Tech Stack

| Layer    | Technology                                                                     |
| -------- | ------------------------------------------------------------------------------ |
| Runtime  | [Bun >=1.4.3 and <1.6.0](https://bun.sh)                                       |
| Language | TypeScript 7.0 (strict mode)                                                   |
| Agent    | [pi-agent-core](https://github.com/earendil-works/pi/tree/main/packages/agent) |
| Server   | [Elysia](https://elysiajs.com/)                                                |
| Frontend | [Svelte 5](https://svelte.dev/) + Vite 8 + Tailwind CSS 4                      |
| Database | SQLite (Bun native) via [Drizzle ORM](https://orm.drizzle.team/)               |
| LLM      | OpenAI-compatible API                                                          |
| Sandbox  | [just-bash](https://github.com/vercel-labs/just-bash)                          |
| Queue    | [bunqueue](https://bunqueue.dev/)                                              |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup instructions, code style guidelines, testing conventions, and PR expectations.

## License

[MIT](LICENSE)
