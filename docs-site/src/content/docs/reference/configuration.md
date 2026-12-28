---
title: Configuration
description: Every environment variable Palim reads at startup, with its default.
---

Palim reads its startup configuration from environment variables, usually
kept in the `.env` file that `bun run setup` creates. They are read once when
Palim starts; restart it after a change. Everything you change while Palim is
running (secrets, variables, connections, models, extension settings) is
managed in the web UI instead.

## Environment Variables

| Variable                 | Purpose                                                                                                  | Default                     |
| ------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------- |
| `OPENAI_API_KEY`         | LLM provider API key                                                                                     | -                           |
| `OPENAI_API_BASE_URL`    | LLM endpoint base URL (required; `bun run setup` asks for it)                                            | -                           |
| `OPENAI_DEFAULT_MODEL`   | Model used while none is selected under **Settings > Models**                                            | -                           |
| `AGENT_WORK_DIR`         | Agent working directory (required; mounted into the sandbox; must not contain the project or `DATA_DIR`) | - (`.env.example`: `.work/`) |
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
| `PORTAL_PUBLIC_URL`      | Public URL of the [portal](/guide/portal/)                                                               | -                           |
| `DATA_DIR`               | Directory for databases, generated content, and external extensions (must not overlap `AGENT_WORK_DIR`)  | `<project>/.palim/`         |
| `SECRETS_MASTER_KEY`     | Derivation key for SecretVault encryption                                                                | -                           |
| `DEBUG`                  | Debug log filter (e.g. `DEBUG=*` shows all logs)                                                         | -                           |
| `NODE_ENV`               | `development` (exactly) allows public webhooks without auth and turns off rate limits; dev machines only | - (production)              |
| `PALIM_USER`, `PALIM_PASSWORD` | Login of the sandbox CLI (`bun run cli`); without them it asks, or without a terminal continues unauthenticated | -              |

Extensions read their own settings from `EXT_<NAME>_<KEY>` variables; see [Extension Settings](#extension-settings) below.

`DATA_DIR` and `AGENT_WORK_DIR` must not overlap, and `AGENT_WORK_DIR` must
not contain the Palim project folder; Palim refuses to start otherwise. A
leading `~` in a path is expanded to your home directory.

### Trusting your own certificate authority

Palim verifies TLS certificates when it calls other servers. If your internal servers use certificates of your own certificate authority, point `NODE_EXTRA_CA_CERTS` to a PEM file with its certificate:

```bash
NODE_EXTRA_CA_CERTS=/etc/ssl/my-ca.crt bun run start
```

The runtime reads this variable when the process starts, before Palim loads `.env`, so it has no effect in the `.env` file of a native installation. Set it in the shell, the service definition, or the container's environment (in a container, also mount the file).

## Extension Settings

Every setting of a bundled extension can be set in the UI (**Settings >
Extensions**, the gear icon next to the extension) or with an environment
variable `EXT_<EXTENSION>_<KEY>`, which takes precedence over the value saved in
the UI. Lists are given as JSON (`'["agents","workflows"]'`). Extensions from
the Extension Hub follow the same pattern; their settings are listed in the UI.

<!-- generated:settings-all -->

## Where configuration lives

- **Environment variables** (`.env`) hold startup configuration: the model
  endpoint, the initial admin account, directories, and network settings.
- **The secret vault** holds credentials, encrypted and access-controlled. See
  [Secrets Management](/reference/secrets/).
- **Variables** hold non-sensitive key/value pairs, stored in plaintext and
  referenced in workflows as `{{var.KEY}}`. See
  [Connections, Secrets, and Variables](/guide/connections-secrets-variables/#variables).
- **Connections** hold reusable access data for outside services. See
  [Connections](/reference/connections/).
