---
title: Docker / Podman
description: Run Palim in a container with the multi-stage Dockerfile and provided compose file.
---

A multi-stage [Dockerfile](https://github.com/jdorner/palim/blob/main/Dockerfile) produces a minimal production image with the operator frontend and the [portal](/guide/portal/) pre-bundled. The portal is served at `/portal/`.

## Quick Start

```bash
# 1. Run setup to create your .env and admin credentials (if you haven't already)
bun run setup

# 2. Load the released image
docker compose pull

# 3. Run with your .env injected at runtime
docker compose up
```

The image comes from `ghcr.io/jdorner/palim` and is built for `amd64` machines. Set `PALIM_VERSION` in `.env` to stay on one version, for example `PALIM_VERSION=0.2.0`; without it, compose uses the newest release. See [Updating Palim](/reference/updating/).

The image is based on Alpine Linux. Its shell is `sh`, not `bash`. External extensions with native npm packages work only if those packages support Alpine (musl).

Or without compose:

```bash
docker run \
  --env-file .env \
  -e WEB_HOST='::' \
  -e AGENT_WORK_DIR=/app/.work \
  -e DATA_DIR=/app/.palim \
  -e OPENAI_API_BASE_URL='http://host.containers.internal:11434/v1' \
  -p 3000:3000 \
  --name palim \
  -it ghcr.io/jdorner/palim:0.2.0
```

Everything above works identically with Podman:

```bash
podman compose up
```

## Build the image yourself

To run your own changes, or on a machine that isn't `amd64`, build the image from the repository. The user menu shows the version and the commit Palim runs from, for example `Palim 0.2.0 (13664cd)`. The image contains no git history, so pass the commit when you build it:

```bash
docker build --build-arg PALIM_COMMIT=$(git rev-parse HEAD) -t palim .
```

Or with compose:

```bash
PALIM_COMMIT=$(git rev-parse HEAD) docker compose up --build
```

Without it, the menu shows only the version number.

To use an image from your own registry with compose, set `PALIM_IMAGE` in `.env`, for example `PALIM_IMAGE=registry.example.com/team/palim`.

## Networking

Set `WEB_HOST=::` so the server binds to all interfaces (IPv4 and IPv6) inside the container, which is required for port mapping to work.

If a reverse proxy (nginx, Caddy, Traefik) sits in front of the container, set `TRUSTED_PROXIES` to its address or network (for example `172.16.0.0/12` for Docker's default bridge networks). Otherwise every client appears with the proxy's IP and shares one rate-limit bucket and login-throttle counter. See [Reverse proxies](/reference/api-security-model/#reverse-proxies).

Containers usually run in UTC. Set `WORKFLOW_TIMEZONE` (for example `Europe/Berlin`) so workflow date functions such as `today()` and `formatDate()` work in your local time.

A [`docker-compose.yml`](https://github.com/jdorner/palim/blob/main/docker-compose.yml) is provided for volume-managed runs with persistent workspace and database data.

## Connecting to a Local LLM

If your LLM runs on the host machine (e.g. llama.cpp on `localhost:11434`), the container cannot reach it via `localhost` because that refers to the container's own network namespace.

The `docker-compose.yml` overrides `OPENAI_API_BASE_URL` with a special hostname that resolves to the host:

| Runtime | Hostname                   |
| ------- | -------------------------- |
| Podman  | `host.containers.internal` |
| Docker  | `host.docker.internal`     |

The provided compose file uses the Podman variant by default. If you use Docker, change it in the `environment` section of `docker-compose.yml`:

```yaml
environment:
  OPENAI_API_BASE_URL: http://host.docker.internal:11434/v1
```

The `environment` key in compose takes precedence over values from `env_file`, so your local `.env` stays unchanged (pointing at `localhost` for native development) while the container gets the correct host-reachable URL at runtime.

## Extension Hub: git access

The image ships `git` and `openssh-client` for the [Extension Hub](/extensions/extension-hub/), which installs extensions from git repositories.

- **HTTPS** repositories need nothing extra; for private ones, enter an access token in the source dialog (stored in the secret vault).
- **SSH** repositories need a key and the server's host key. The container runs as root, so either mount them to `/root/.ssh`, or point git at mounted files:

```yaml
volumes:
  - ./secrets/palim_deploy_key:/run/secrets/palim_deploy_key:ro
  - ./secrets/known_hosts:/run/secrets/known_hosts:ro
environment:
  GIT_SSH_COMMAND: ssh -i /run/secrets/palim_deploy_key -o UserKnownHostsFile=/run/secrets/known_hosts -o BatchMode=yes
```

Use a read-only deploy key, and keep `BatchMode=yes` when you set `GIT_SSH_COMMAND` yourself, so a missing key fails instead of waiting for a prompt. Create `known_hosts` with `ssh-keyscan -p <port> <host> > known_hosts`.

## Volumes

The compose file defines two named volumes:

| Volume     | Mounted at    | Purpose                                                          |
| ---------- | ------------- | ---------------------------------------------------------------- |
| `app-work` | `/app/.work`  | Agent workspace (tasks, inbox, wiki, workflows)                  |
| `app-db`   | `/app/.palim` | Default `DATA_DIR` containing SQLite databases (bunqueue, palim) |

Data in these volumes persists across container restarts and image rebuilds.

The compose file sets `AGENT_WORK_DIR` and `DATA_DIR` to these paths, so paths
in your `.env` for native development don't apply in the container. With
`docker run`, pass them yourself with `-e`, as in the examples on this page.

### Using host directories instead

If you prefer to mount directories from your host (e.g. to access workspace files directly or share them with other tools), replace the named volumes with bind mounts in `docker-compose.yml`:

```yaml
volumes:
  - ~/palim-work:/app/.work
  - ~/palim-db:/app/.palim
```

Or with `docker run`:

```bash
docker run \
  --env-file .env \
  -e WEB_HOST='::' \
  -e AGENT_WORK_DIR=/app/.work \
  -e DATA_DIR=/app/.palim \
  -v ~/palim-work:/app/.work \
  -v ~/palim-db:/app/.palim \
  -p 3000:3000 \
  --name palim \
  -it ghcr.io/jdorner/palim:0.2.0
```

Note: the container runs as root, so files created inside will be owned by `root` on the host. With Podman you can add `--userns=keep-id` to map the container root to your host user.

## Users and first login

User accounts are stored in the database volume, so they survive container restarts and rebuilds.

On the very first start Palim creates the admin account from `AUTH_ADMIN_USER` and `AUTH_ADMIN_PASSWORD`. `bun run setup` generates the password, writes it to `.env`, and prints the credentials at the end. You can also set it yourself in `.env` (or in the compose `environment` section). If it's empty, read the generated password from the container log, where it's printed once:

```bash
docker compose logs app | grep -i password
```

If admin access is lost, run the break-glass command inside the running container:

```bash
docker compose exec app bun run reset-admin            # or: ... reset-admin <username>
```

See [Users and Roles](/guide/users-and-roles/) for managing accounts.

## Environment Variables

The container reads environment variables from two sources (in order of precedence):

1. **`environment`** in `docker-compose.yml` - explicit overrides (highest priority)
2. **`env_file`** - your `.env` file injected at runtime

This means you can keep your `.env` pointed at `localhost` for native development while compose overrides only what's needed for the container context.

See [Configuration](/reference/configuration/) for all available variables.

## Backup

`bun run backup` saves neither your `.env` with the vault key nor the files in the `app-work` volume, except the workflows. See [Backup and Restore](/reference/backup/#docker-and-podman).
