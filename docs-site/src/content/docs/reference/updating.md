---
title: Updating Palim
description: How to update Palim to a new release, from the repository or as a container, and how to go back.
---

Every release has a version number, such as `0.2.0`, and a list of changes on the
[releases page](https://github.com/jdorner/palim/releases). The user menu at the top
right shows which version and commit you are running.

## Before every update

1. **Read the release notes** of all versions between yours and the new one,
   especially **Before you update**.
2. **Note your current version and commit** from the user menu. You need them to go
   back.
3. **Create a backup** with `bun run backup`, and save `.env` and `.env.keys` as well.
   In a container, copy the backup out of the volume. See
   [Backup and Restore](/reference/backup/).

Palim updates its database by itself on the first start of the new version. An older
version can't be relied on to work with the updated database, so the backup is your way back.

## Installed from the repository

The example updates to version 0.2.0. Stop Palim, then run in its folder:

```bash
git fetch --tags
git checkout v0.2.0
bun install --frozen-lockfile
cd frontend && bun install --frozen-lockfile && bun run build && cd ..
cd portal && bun install --frozen-lockfile && bun run build && cd ..
bun run start
```

Git reports a "detached HEAD" after the checkout. That is fine: you are on the exact
state of the release.

## Running as a container

The images are at `ghcr.io/jdorner/palim`, one tag per version, for `amd64` machines.
On other machines, [build the image yourself](/reference/docker/#build-the-image-yourself).

Set the version in the `.env` next to `docker-compose.yml`:

```bash
PALIM_VERSION=0.2.0
```

Then load it and restart:

```bash
docker compose pull app
docker compose up -d
```

Without `PALIM_VERSION`, compose uses `latest`, the newest release. With a fixed
version, you decide when to update.

If your `docker-compose.yml` is older than 0.2.0, take over the `image` line from the
[current file](https://github.com/jdorner/palim/blob/main/docker-compose.yml) first. Keep your
volumes as they are: they hold your data.

## After the update

Sign in and check the version in the user menu, then that your workflows, connections,
and extensions are there. The log shows warnings about settings that need your attention.
Extensions from the [Extension Hub](/extensions/extension-hub/) are updated separately,
on its page.

## Go back to the previous version

:::caution
Going back restores the backup from before the update. Everything that happened in
Palim since then is lost.
:::

From the repository: stop Palim and run the commands from
[above](#installed-from-the-repository) with the old version, but restore the backup
before the last one, `bun run start`:

```bash
bun run restore <backup>
```

Versions before 0.2.0 have no tag. Use the commit you noted instead, for example
`git checkout 2026421`.

As a container: set `PALIM_VERSION` back to the old version, then restore with that
version. The example expects the copied backup in `./palim-backups`:

```bash
docker compose pull app
docker compose stop app
docker compose run --rm -v ./palim-backups:/restore app \
  bun run restore /restore/<backup>
docker compose up -d
```

[Restore a backup](/reference/backup/#restore-a-backup) explains what is different
afterwards. For example, everybody has to sign in again.
