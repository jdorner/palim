---
title: Backup and Restore
description: What a Palim backup contains, what you have to keep yourself, and how to restore an installation.
---

`bun run backup` saves an installation into one folder, and `bun run restore`
brings it back, on the same machine or a new one.

:::danger[Keep the vault key yourself]
The backup does **not** contain the key that decrypts your secrets. If you lose
the key, every stored password, API key, and account sign-in in the backup is lost
for good. Nobody can recover them.

Your files in the work directory are not in the backup either, except the
workflows. See [What you have to do](#what-you-have-to-do).
:::

## What is in a backup

| Content | In the backup |
| --- | --- |
| Users, roles, chats, workflow runs, approved workflow versions, data tables, connections, settings | Yes |
| Secrets | Yes, encrypted |
| Schedules and finished jobs | Yes |
| Installed external extensions and Extension Hub sources | Yes |
| Files uploaded in the portal but not sent yet | Yes |
| Workflow files (`workflows/` in the work directory) | Yes |
| All other files in the work directory | **No**, unless you [include](#include-more-of-the-work-directory) them |
| `.env`, `.env.keys`, and `SECRETS_MASTER_KEY` | **No** |
| Palim itself, the language model, and your reverse proxy setup | No |

Only the secrets are encrypted. Chats, tables, and password hashes are
readable for anyone who has the backup.

## What you have to do

Palim can't do these for you:

1. **Save the vault key and the configuration once**, and again after every
   change: `.env`, and `.env.keys` if you have that file. If the key comes from
   somewhere else, such as the environment of your container, save
   `SECRETS_MASTER_KEY` from there.
2. **Keep the key away from the backups**, for example in a password manager.
   Whoever has both can read all your secrets.
3. **Back up the work directory** (`AGENT_WORK_DIR`) with your usual backup tool. It
   can be large, and it holds your own files, so Palim leaves it to you. In Docker
   and Podman it is a named volume by default, which a backup of your files easily
   misses. Save it at about the same time as Palim: runs and tasks refer to files in
   it.
4. **Copy backups to another machine or disk.** By default they are on the same
   disk as Palim.
5. **Protect the copies**, for example with an encrypted drive.
6. **Run backups regularly and delete old ones.** Palim does neither by itself.
7. **Try a restore** on a spare machine before you need one.

## Create a backup

Palim can keep running:

```bash
bun run backup
```

The backup is a folder named after the time in UTC, by default in
`<DATA_DIR>/backups/`:

```text
palim-backup-20270104-083000/
  manifest.json   <- version, time, and checksums
  data.tar.gz     <- databases, extensions, portal uploads
  work.tar.gz     <- the workflow files
```

Always copy the whole folder. To write it somewhere else, use `--out`:

```bash
bun run backup --out /mnt/backup-disk/palim
```

The target can't be inside the work directory, because the agent could read it
there.

If files change while they are read, the command lists them. Their copy may be
incomplete. To rule that out, stop Palim before the backup.

### Include more of the work directory

`--include` adds a file or folder that is directly in the work directory. Repeat it
for more than one:

```bash
bun run backup --include inbox --include archive
```

### Run it every night

For example with cron, every night at 2:30:

```text
30 2 * * * cd /path/to/palim && bun run backup --out /mnt/backup-disk/palim
```

Cron often doesn't find `bun`; then use its full path. Check now and then that new
backups arrive.

## Restore a backup

:::caution
A restore replaces the current data with the state of the backup. Everything that
happened since is no longer in Palim. The previous data is moved aside, not deleted.
In the work directory, only the workflows and the entries you included are replaced.
:::

1. **Stop Palim** and close every other program that has its databases open, such as a
   database viewer. Otherwise the restore refuses to run. On Linux,
   `fuser -v <DATA_DIR>/*.db` shows what is still using them.
2. **Check the key.** The `SECRETS_MASTER_KEY` or `.env.keys` has to be the one
   from the time of the backup.
3. **Restore.** You need free disk space for the unpacked backup:

   ```bash
   bun run restore /mnt/backup-disk/palim/palim-backup-20270104-083000
   ```

4. **Restore the work directory** from your own backup if its files are lost too. Leave
   out `workflows/`, which the previous step restored.
5. **Start Palim** and sign in, with the password from the time of the backup.
6. **Check** that workflows, connections, and tables are there.
7. **Delete the previous data** once everything works. The command prints where it
   is: `before-restore-<time>` in the data directory and `.before-restore-<time>` in
   the work directory. The agent can read the one in the work directory until you
   delete it.

Before anything is replaced, the restore checks that the backup is complete and
undamaged, that it doesn't come from a newer Palim, and that the vault key fits. If
a check fails, your current data stays as it is.

### On a new machine

1. Install the same Palim version as before, or a newer one
   ([Installation](/start/installation/)), but don't start it.
2. Instead of running the setup wizard, put your saved `.env` and `.env.keys` in
   place. Check the paths in `.env`: `AGENT_WORK_DIR` and `DATA_DIR` may be different
   on the new machine.
3. Build the web interface as described under
   [Installation](/start/installation/).
4. Continue with step 3 above.

### What is different after a restore

- **Everybody has to sign in again.** Accounts, roles, and passwords are those from
  the backup. If you removed someone's access since, remove it again.
- **Unfinished jobs don't continue.** Running them again could repeat something, such
  as sending an e-mail twice. Workflow runs that were in the middle of a step are
  marked as failed, and you can start them again. Runs that wait for a person
  or a signal keep waiting. To let the jobs continue instead, add `--keep-jobs`.
- **Schedules continue** with their next regular time.
- **Other services don't go back in time.** Mails that were sent and records that were
  created since the backup still exist there.

### If the vault key is lost

You can still restore everything except the secrets:

```bash
bun run restore <backup> --discard-secrets
```

Set a new key before you start Palim, then enter all secrets again and sign in to
your OAuth2 connections again.

## Docker and Podman

Create a backup in the running container and copy it out of the volume. With Podman,
use `podman compose` instead:

```bash
docker compose exec app bun run backup
docker compose cp app:/app/.palim/backups ./palim-backups
```

To restore, stop the app and run the command in a temporary container with the same
volumes. The example mounts the copied backups:

```bash
docker compose stop app
docker compose run --rm -v ./palim-backups:/restore app \
  bun run restore /restore/palim-backup-20270104-083000
docker compose start app
```

Two things are still missing: your `.env` with the vault key, which is on the host, and
the other files of the work directory, which are in the `app-work` volume. This copies
them out:

```bash
docker compose cp app:/app/.work ./palim-work
```

## Before an update

Create a backup before you update Palim. A newer version can restore older backups,
but not the other way round: to go back, reinstall the old version and restore the
backup you made with it. [Updating Palim](/reference/updating/) describes both ways.
