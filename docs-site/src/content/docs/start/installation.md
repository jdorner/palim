---
title: Installation
description: Install Palim, connect it to a model, and open the web UI for the first time.
---

This guide gets Palim running on your machine. You need [Bun](https://bun.sh)
1.4.3 or newer (below 1.6) and access to an OpenAI-compatible language model (a local
llama.cpp server or a remote API).

## 1. Install dependencies

```bash
bun install
```

## 2. Run the setup wizard

The interactive setup creates your `.env` file, prompts for your model
configuration, generates credentials for the admin account and secret vault,
and builds the operator and portal web UIs:

```bash
bun run setup
```

Prefer to do it by hand? Copy the example environment file, edit the values,
and build the frontend yourself:

```bash
cp .env.example .env
# edit .env with your model URL, key, and default model
cd frontend && bun install && bun run build && cd ..
```

## 3. Point Palim at a model

Set these in `.env`:

- `OPENAI_API_BASE_URL` - your model endpoint (defaults to a local
  `http://localhost:11434/v1`).
- `OPENAI_API_KEY` - the key for your provider. Local servers often accept any
  value.
- `OPENAI_DEFAULT_MODEL` - the model name to use by default.

If you run a local model with llama.cpp or llama-swap, your data stays on your
network.

## 4. Start Palim

```bash
bun run start
```

Then open the web UI at `http://localhost:3000`. You can change the address
with `WEB_HOST` and `WEB_PORT`.

## 5. Sign in

Palim always requires a login. On first start it creates an `admin` account.
If you ran the setup wizard, sign in with the username and password it printed
at the end (they're also in `.env` as `AUTH_ADMIN_USER` and
`AUTH_ADMIN_PASSWORD`), then change the password from the web UI. Without the
wizard, set `AUTH_ADMIN_PASSWORD` in `.env` yourself, or leave it empty and copy
the generated password from the log, where it's printed once.
To give other people their own accounts, see
[Users and Roles](/guide/users-and-roles/).

:::tip[Working directory]
Palim does all its file work inside the folder set by `AGENT_WORK_DIR`
(defaults to `.work/`). That folder is its entire world; it cannot touch
anything outside it.
:::

## Next steps

- Follow the [Quickstart](/start/quickstart/): ask the chat for a summary and
  turn it into a daily workflow.
- Learn the [chat](/guide/chat/) and how to
  [build workflows in it](/guide/workflows-in-chat/).
- Process documents with [the inbox](/recipes/document-inbox/) when you need it.
- Store access data for your services under
  [connections, secrets, and variables](/guide/connections-secrets-variables/).
- Add accounts for others under [users and roles](/guide/users-and-roles/).
