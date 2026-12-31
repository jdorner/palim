/**
 * Restores a backup made by `createBackup`. Everything is unpacked and checked
 * next to the current data first; only then are the two swapped, and the
 * previous data is kept.
 *
 * @module
 */

import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Value } from "@sinclair/typebox/value";
import type { MasterKey } from "@src/app/secretFactory";
import { schema } from "@src/db";
import { SecretVault, VAULT_CANARY_CONFIG_KEY, VaultKeyMismatchError } from "@src/secrets/vault";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  APP_DB,
  BACKUP_FORMAT,
  type BackupManifest,
  BackupManifestSchema,
  DATA_ARCHIVE,
  DATA_ASIDE_PREFIX,
  DATA_FOLDERS,
  fileTimestamp,
  MANIFEST_FILE,
  type PalimDirs,
  QUEUE_DB,
  runTar,
  STAGING_PREFIX,
  sha256File,
  WORK_ARCHIVE,
  WORK_ASIDE_PREFIX,
} from "./format";

/** Options of {@link restoreBackup}. */
export interface RestoreBackupOptions extends PalimDirs {
  /** The backup directory. */
  backupPath: string;
  /** Vault master key of this installation, if it has one. */
  masterKey: MasterKey | undefined;
  /** Newest migration this Palim knows. */
  supportedSchemaVersion: number;
  /** Let jobs that were waiting or running continue (default: drop them). */
  keepJobs?: boolean;
  /** Drop all stored secrets, for when the master key is lost. */
  discardSecrets?: boolean;
  /** Time of the restore (default: now). */
  now?: Date;
}

/** Result of {@link restoreBackup}. */
export interface RestoreBackupResult {
  /** What was restored. */
  manifest: BackupManifest;
  /** Jobs that had not finished and were dropped. */
  droppedJobs: number;
  /** Folders holding the replaced data; empty when there was none. */
  previous: string[];
}

/**
 * Makes sure no server uses a database. SQLite only leaves WAL mode when
 * nobody else has the file open, which also holds across containers. The
 * switch writes the WAL back, so the file set aside is complete; Palim turns
 * WAL on again at boot.
 *
 * @param path - Database to check; may be missing
 * @throws When the database is in use
 */
function assertNotInUse(path: string): void {
  if (!existsSync(path)) return;
  const db = new Database(path, { readwrite: true, create: false });
  try {
    db.run("PRAGMA journal_mode = DELETE");
  } catch (err) {
    throw new Error(
      `${path} is in use (${(err as Error).message}). Stop Palim and close every other program that has the file open, ` +
        `such as a database viewer. "fuser -v ${path}" shows which ones.`,
    );
  } finally {
    db.close();
  }
}

/**
 * Reads and checks a manifest and the archives' checksums.
 *
 * @param backupPath - The backup directory
 * @param supportedSchemaVersion - Newest migration this Palim knows
 * @returns The manifest
 * @throws When the backup is incomplete, damaged, or from a newer Palim
 */
async function readBackup(backupPath: string, supportedSchemaVersion: number): Promise<BackupManifest> {
  const file = Bun.file(join(backupPath, MANIFEST_FILE));
  if (!(await file.exists())) throw new Error(`${backupPath} is not a Palim backup (no ${MANIFEST_FILE}).`);
  const manifest: unknown = await file.json();
  if (!Value.Check(BackupManifestSchema, manifest)) throw new Error(`${MANIFEST_FILE} is not valid.`);
  if (manifest.format > BACKUP_FORMAT || manifest.schemaVersion > supportedSchemaVersion) {
    throw new Error(
      `The backup comes from a newer Palim (${manifest.palimVersion}). Install that version or a later one, then restore.`,
    );
  }
  for (const archive of [DATA_ARCHIVE, WORK_ARCHIVE] as const) {
    const path = join(backupPath, archive);
    if (!existsSync(path)) throw new Error(`The backup is incomplete: ${archive} is missing.`);
    if ((await sha256File(path)) !== manifest.sha256[archive]) {
      throw new Error(`The backup is damaged: the checksum of ${archive} does not match.`);
    }
  }
  return manifest;
}

/**
 * Prepares the unpacked main database: checks the master key against its
 * vault and signs everybody out, so no session that ended since comes back.
 *
 * @param path - The unpacked `palim.db`
 * @param masterKey - Master key of this installation
 * @param discardSecrets - Drop the secrets instead of checking the key
 * @throws When the stored secrets cannot be read with the key
 */
async function prepareAppDb(path: string, masterKey: MasterKey | undefined, discardSecrets: boolean): Promise<void> {
  const sqlite = new Database(path, { readwrite: true, create: false });
  try {
    if (discardSecrets) {
      sqlite.run("DELETE FROM secrets_vault");
      sqlite.run("DELETE FROM app_config WHERE key = ?", [VAULT_CANARY_CONFIG_KEY]);
    } else if (masterKey) {
      try {
        await SecretVault.create({
          database: drizzle(sqlite, { schema }),
          masterKey: masterKey.key,
          legacyKeys: masterKey.legacyKeys,
        });
      } catch (err) {
        if (!(err instanceof VaultKeyMismatchError)) throw err;
        throw new Error(
          "The vault key of this installation does not match the backup. Put the SECRETS_MASTER_KEY or .env.keys of the " +
            "backed-up installation in place. If it is lost, --discard-secrets restores everything except the secrets.",
        );
      }
    } else if (sqlite.query("SELECT 1 FROM secrets_vault LIMIT 1").get()) {
      throw new Error(
        "The backup holds encrypted secrets, but this installation has no vault key. Put the SECRETS_MASTER_KEY or " +
          ".env.keys of the backed-up installation in place. If it is lost, --discard-secrets restores everything " +
          "except the secrets.",
      );
    }
    sqlite.run("DELETE FROM user_sessions");
  } finally {
    sqlite.close();
  }
}

/**
 * Drops jobs that had not finished. Running them again could repeat what they
 * did after the backup, e.g. send a mail twice. Their workflow runs fail at
 * boot like those a restart interrupts. Schedules stay.
 *
 * @param path - The unpacked `bunqueue.db`
 * @returns Number of dropped jobs
 */
function dropUnfinishedJobs(path: string): number {
  const db = new Database(path, { readwrite: true, create: false });
  try {
    return db.run("DELETE FROM jobs WHERE state NOT IN ('completed', 'failed')").changes;
  } finally {
    db.close();
  }
}

/** Renames that can be taken back when a later one fails. */
class Moves {
  private readonly done: { from: string; to: string }[] = [];

  /**
   * @param from - Existing path
   * @param to - New path on the same file system
   */
  move(from: string, to: string): void {
    renameSync(from, to);
    this.done.push({ from, to });
  }

  /** Takes every rename back, the latest first. */
  undo(): void {
    for (const { from, to } of this.done.reverse()) renameSync(to, from);
  }
}

/**
 * Restores a backup into the data and work directory.
 *
 * @param options - Backup, directories, key and choices
 * @returns What was restored and where the previous data is
 * @throws When Palim runs, the backup does not fit, or a step fails; the current data is then unchanged
 */
export async function restoreBackup(options: RestoreBackupOptions): Promise<RestoreBackupResult> {
  const { backupPath, dataDir, workDir, masterKey, now = new Date() } = options;
  const manifest = await readBackup(backupPath, options.supportedSchemaVersion);
  const assertStopped = () => {
    for (const db of [APP_DB, QUEUE_DB]) assertNotInUse(join(dataDir, db));
  };
  assertStopped();

  const stamp = fileTimestamp(now);
  const stagedData = join(dataDir, `${STAGING_PREFIX}${stamp}`);
  const stagedWork = join(workDir, `${STAGING_PREFIX}${stamp}`);
  const previousData = join(dataDir, `${DATA_ASIDE_PREFIX}${stamp}`);
  const previousWork = join(workDir, `${WORK_ASIDE_PREFIX}${stamp}`);
  const moves = new Moves();
  try {
    mkdirSync(stagedData, { recursive: true, mode: 0o700 });
    mkdirSync(stagedWork, { recursive: true });
    await runTar(["-xzf", join(backupPath, DATA_ARCHIVE), "-C", stagedData, "--no-same-owner"]);
    await runTar(["-xzf", join(backupPath, WORK_ARCHIVE), "-C", stagedWork, "--no-same-owner"]);

    await prepareAppDb(join(stagedData, APP_DB), masterKey, options.discardSecrets ?? false);
    const droppedJobs = options.keepJobs ? 0 : dropUnfinishedJobs(join(stagedData, QUEUE_DB));

    // Unpacking can take minutes: check again that nobody started Palim meanwhile.
    assertStopped();

    mkdirSync(previousData, { mode: 0o700 });
    mkdirSync(previousWork);
    try {
      for (const name of [APP_DB, QUEUE_DB, ...DATA_FOLDERS]) {
        if (existsSync(join(dataDir, name))) moves.move(join(dataDir, name), join(previousData, name));
      }
      // Only what the backup brings is replaced; the user's other files stay.
      const current = new Set(readdirSync(workDir));
      for (const name of readdirSync(stagedWork)) {
        if (current.has(name)) moves.move(join(workDir, name), join(previousWork, name));
      }
      for (const name of readdirSync(stagedData)) moves.move(join(stagedData, name), join(dataDir, name));
      for (const name of readdirSync(stagedWork)) moves.move(join(stagedWork, name), join(workDir, name));
    } catch (err) {
      moves.undo();
      throw err;
    }

    const previous = [previousData, previousWork].filter((dir) => {
      if (readdirSync(dir).length > 0) return true;
      rmdirSync(dir);
      return false;
    });
    return { manifest, droppedJobs, previous };
  } catch (err) {
    // Empty after an undo; rmdir would refuse to delete anything that is not.
    for (const dir of [previousData, previousWork]) if (existsSync(dir)) rmdirSync(dir);
    throw err;
  } finally {
    rmSync(stagedData, { recursive: true, force: true });
    rmSync(stagedWork, { recursive: true, force: true });
  }
}
