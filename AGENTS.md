# AGENTS.md

## Overview

**Palim** is an AI agent platform built on [pi-agent-core](https://github.com/earendil-works/pi/tree/main/packages/agent) and **Bun**: a conversational agent plus job queues, a plugin-style extension system, a Svelte 5 web UI, and local LLM inference via llama.cpp / llama-swap (any OpenAI-compatible endpoint works).

The agent works in a just-bash sandbox: `AGENT_WORK_DIR` is mounted read/write at `/home/user/work`, skills at `/home/user/skills`; nothing else on the host is reachable. Skills are markdown (`<ext>/skills/<skill>/SKILL.md` with `name`/`description` frontmatter), read at runtime via `skill read <name>`.

**Further reading:** `DESIGN.md` (UI design and UX rules: components, patterns, workflows; follow it for every frontend, portal and extension UI change), `ARCHITECTURE.md` (implementation internals: workflow engine, signals, human tasks, template expressions, extension UI build, extension hub, i18n, auth), `docs-site/src/content/docs/developers/extensions/` (full `ExtensionContext` API), `docs-site/src/content/docs/reference/api-security-model.md`, `docs-site/src/content/docs/reference/secrets.md`, `docs-site/src/content/docs/reference/connections.md`, `docs-site/src/content/docs/guide/portal.md`, `docs-site/src/content/docs-site/src/content/docs/extensions/<name>.md`.

## Runtime & Tooling

- **Runtime:** Bun >=1.4.3 and <1.6.0
- **Language:** TypeScript 7.0.2+ (ESNext, bundler module resolution, strict mode)
- **Linter/Formatter:** Biome (`bun run check`)
- **Frontend / portal:** Svelte 5 + Vite 8 + Tailwind CSS 4, built to `frontend/dist/` and `portal/dist/`, served by Elysia
- **Database:** Drizzle ORM + Bun's native SQLite (WAL mode). Migrations in `drizzle/`.
- **Config:** all env vars are read in `src/config.ts` (see `.env.example`). Extension config comes from `EXT_<NAME>_<KEY>`. `DATA_DIR` (default `.palim/`) and `AGENT_WORK_DIR` must not overlap, and `AGENT_WORK_DIR` must not contain the project (`assertDirectoryLayout`).

## Layout

```text
src/
├── app/boot.ts       # AppBootstrap: create() then start()
├── config.ts         # Centralized env-based config
├── models.ts         # LLM model discovery
├── db/ session/      # Drizzle connection + schema, chat session persistence
├── jobs/ queue/      # Agent/chat queues on bunqueue (ManagedQueue), job logs
├── present/          # Chat cards: card type registry, sandbox program `present`
├── web/              # Elysia server, auth, /api routes (routes/), ExtensionRouter for /ext/*
├── extensions/
│   ├── engine/       # Registry, discovery, lifecycle, UI builder, watcher (not extension code)
│   ├── core/         # Core extensions: filewatcher, scheduler, webhooks, workflows
│   └── <name>/       # Other extensions (index.ts default-exports an Extension)
├── auth/ secrets/ variables/   # RBAC + identity API, SecretVault, plaintext VariableStore
├── backup/           # Backup and restore of DATA_DIR + workflow files (CLIs in tools/)
├── connections/      # Connections: core types (http), service (table + vault scope), type registry
├── hitl/ portal/     # Human tasks service, portal workflow launchers and uploads
├── skills/ tools/    # Skill loading, file tools + sandbox setup
└── utils/
shared/               # Types + pure helpers for backend and frontend; domain modules, no barrel
frontend/src/         # Operator UI: routes/, components/, lib/ (stores, i18n, extensionKit)
portal/src/           # End-user portal (separate package; `$lib` = frontend/src/lib, `$shared` = shared/)
```

## Rules and Gotchas

### Extensions

- Extensions live in `src/extensions/<name>/index.ts` (core: `src/extensions/core/<name>/`) and default-export an `Extension` (manifest + `initialize` + `shutdown`). Routes are auto-prefixed `/ext/<name>/`; `{ public: true }` only for self-authenticating callbacks.
- `@palim/ui` (`frontend/src/lib/extensionKit.ts`) may export only stateless components. Its components live in `frontend/src/lib/components/` and that folder holds nothing else: app components go to `frontend/src/components/<area>/`. Extension code may not import `$lib/*`.
- Bun quirk: an `onResolve` hook returning `undefined` drops the import from the bundle, so every resolve hook in `uiBuilder.ts` has an exact filter and always returns a path.
- Extension `.svelte` changes need a rebuild (toggle the extension; core ones need a restart).
- `registry.loadOne()` purges `require.cache` for reloads, which does nothing under `bun --watch`/`--hot`: hub updates in `bun run dev` need a restart.

### Workflows

- Graph rules (dominators, iterator bodies, dead branches, roots/terminals) live only in `shared/workflowTopology.ts`. Backend and frontend both call `analyzeWorkflowGraph`; never re-derive them locally.
- Run transition rules (join barrier, dead branches, iterator cycling, fail-fast, completion) live only in `advance()` in `runKernel.ts`, which is pure. The coordinator applies its patch and runs its effects; it never decides graph state itself. Every run-state write (start, waits, timeouts) goes through a kernel event and `applyPatch`.
- A run executes the definition version it was started with. Code that handles an existing run gets its definition only through `definitionOfRun` (`versionStore.ts`), never by looking up the workflow name.
- Every signal delivery goes through `deliverSignal` (`signalDelivery.ts`). Never resume a waiting step another way.
- Versions, runs and approval of a workflow move to another name only in `approveDefinition` (`approvalStore.ts`), never without a person's approval: secrets and connections are granted by name.
- The run lifecycle lives only in `workflowRuns.ts`: starting, describing, and tearing down runs, scanning the steps queue for a run's jobs, and the steps-queue event handlers. A new per-run resource is released in `forget()`, which both run deletion and the queue monitor's clean use. Code outside the extension (`boot.ts`) reaches it only through `src/web/workflowRunHooks.ts`, never by importing the run or signal stores.
- Whether a trigger type takes a `ref` is decided only by `triggerRefMode` in `shared/workflows.ts`. Extensions add trigger types through `ctx.triggerTypes`; never add one to a hardcoded list.
- Whether a workflow may start automatically (event trigger, another workflow, the portal) is decided only by `isAutoStartable` in `approvalStore.ts`; which version a start uses only by `startSelection.ts`. Never start a workflow from the loaded files directly: they are a working copy the agent can write.
- The consumer a run's secrets and connections are checked against comes only from `consumerOfRun` (`runConsumer.ts`), so test runs get none of the workflow's grants.
- A route that approves, restores, saves or deletes a definition or switches automatic starts needs `login: true` in `src/web/authorize.ts`, so agents and workflow steps cannot call it.
- Workflow steps always act as the built-in `system:workflows` account (`mintWorkflowsToken`), never as the user who started the run; `initiatorUserId` only decides who sees the results. That account must never get `workflows:manage`: only its holders may start test runs (`forManualStart` in `startSelection.ts`).
- Template functions must be total (never throw; bad input yields `""`, `null`, `[]`, or `NaN`) and read data fields through `ownProp`. Their names and categories come only from `shared/templateFunctionMeta.ts`, which backend, validator, and frontend autocomplete all share.
- `secret` and `env` are resolved only as plain references and must never enter the evaluator scope.
- Forms (fields, checks, rules, normalization) live only in `shared/forms/`, which imports nothing from outside itself except `subscript/justin` (only its `parse`) and `shared/templateFunctions`. Server and portal both call `evaluateForm` (portal rendering: `formState`); never validate form data or evaluate rules another way. Rule expressions run only in the interpreter in `expression.ts`, never through `subscript`'s evaluator. A new field type or rule needs cases in `spec/cases/`.
- Form answers refer to files as `{ id }`; only `PortalUploads.resolve()` turns them into files in the work directory, and every caller ends it with `commit()` or `rollback()`.
- `shared/templateFunctions/` must run in the browser too: no `Buffer`, `Bun` or `node:*`.
- `humanTask`, portal triggers, and the portal are experimental and active only with `HITL_ENABLED=true`.

### Documentation

- The docs live only in the Starlight site `docs-site/src/content/docs/` (`docs/` holds just the README images). Update the matching page with every user-visible change; `docs-site/astro.config.mjs` holds the sidebar.
- Step type pages (`reference/step-types/`), trigger type pages (`reference/trigger-types/`) and the template function list are generated by `docs-site/scripts/generate-reference.ts` from a booted Palim and `shared/templateFunctionMeta.ts`, and are not committed. Change a step or trigger type's `label`, `description`, schemas, `docs` or `stepDocs/<type>.md` instead; `bun run build` in `docs-site/` regenerates them.
- Extension settings tables are generated too: a page shows them with `<!-- generated:settings <extension> -->` (rendered by `src/plugins/remarkGeneratedSettings.mjs` from each manifest's `settingsSchema`). Never hand-write a setting's default or env variable; change the schema's `title`, `description` or `default`. The build fails when a page under `extensions/` lacks the marker for an extension with settings.
- Link between pages with absolute site paths (`/reference/workflows/definitions/#human-tasks`), not relative `.md` paths, and without the `/palim` base: `rehypeBaseLinks` adds it. `cd docs-site && bun run build` fails on a link to a missing page or heading.
- `.github/workflows/docs.yml` builds the site for pull requests and deploys it to GitHub Pages (`https://jdorner.github.io/palim/`) on every push to `main` that touches `docs-site/`, `shared/` or `src/extensions/`. Screenshots are not taken in CI: run `bun run screenshots` in `docs-site/` and commit the PNGs.

### i18n

- Never hardcode UI strings. Add each key to `frontend/src/locales/en.json` and `de.json` (or the extension's `locales/`); `catalogs.test.ts` enforces key parity and that core keys are used.
- Format dates and numbers via `i18n.format` / `activeFormat()`, not hardcoded locales.
- Backend API errors, agent output, and skills are not translated.

## Coding Conventions

- **File naming:** camelCase for backend (`src/`, `shared/`), extension entry points are always `index.ts`
- **Validation:** TypeBox schemas (`Type.Object()`) + `Value.Check()` / `Value.Errors()` for all inputs
- **Documentation:** JSDoc on all exports with `@param`, `@returns`, `@throws`
- **File I/O:** Use `Bun.file()` / `Bun.write()` instead of `node:fs`
- **File discovery:** Use `Bun.Glob` instead of manual directory walking
- **No hardcoded URLs/ports:** Derive from `src/config.ts` or env vars
- **Tool implementation:** Implements `AgentTool` from pi-agent-core, TypeBox parameter schemas, file tools enforce path scoping to `WORK_DIR`
- **Path aliases:** `@src/*` → `./src/*`, `@shared/*` → `./shared/*`, `@ext/sdk` → `./src/extensions/sdk.ts`, `@ext/types` → `./src/extensions/types.ts`
- **Type checking:** Always run `bunx tsc --noEmit` without file arguments. Passing individual files makes tsc ignore tsconfig.json.

## Common Commands

```bash
bun install              # Install dependencies
bun run setup            # Interactive first-time setup (.env, LLM config, admin password, frontend + portal build)
bun run start            # Start (no file watching); UI at http://localhost:3000 by default
bun run dev              # Start with file watching
bun run check            # Lint and format (Biome, writes fixes); `bun run lint` only checks
bun run cli              # Sandbox CLI (interactive shell)
bun run test             # Backend tests only (forces NODE_ENV=test, loads only .env.test, never .env)
bun run verify           # Everything CI checks: lint, tsc, backend tests, svelte-check + tests in frontend/ and portal/. Run before reporting work done; also the pre-push hook
bun run ci:local         # The real CI workflow in Docker via act (clean env, pinned Bun); for ci.yml changes or "green locally, red in CI"
bun run eval:workflows   # Workflow design eval: chat agent writes workflows, checks print as a table (needs the LLM; --runs, --scenario, --model)
bun run reset-admin [username]   # Break-glass: re-enable user, grant admin, print new password
bun run backup                   # Back up databases, extensions and workflows (never the vault key)
bun run restore <backup>         # Restore a backup; Palim must be stopped
cd frontend && bun run build     # Build frontend
cd portal && bun install && bun run build  # Build portal (served at /portal/; dev: bun run dev on :5174)
```
