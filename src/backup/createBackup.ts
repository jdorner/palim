/**
 * Creates a backup of the databases, the persistent folders and the workflow
 * files. Safe while Palim runs.
 *
 * @module
 */

import { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isPathInside } from "@src/config";
import {
  APP_DB,
  BACKUP_FORMAT,
  BACKUPS_FOLDER,
  type BackupManifest,
  DATA_ARCHIVE,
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
  WORKFLOWS_FOLDER,
} from "./format";

/** Options of {@link createBackup}. */
export interface CreateBackupOptions extends PalimDirs {
  /** Directory the backup is created in; defaults to `<dataDir>/backups`. */
  outDir?: string;
  /** Names of further top-level work directory entries to back up. */
  include?: string[];
  /** Palim version recorded in the manifest. */
  palimVersion: string;
  /** Time of the backup (default: now). */
  now?: Date;
}

/** Result of {@link createBackup}. */
export interface CreateBackupResult {
  /** The backup directory. */
  path: string;
  /** Entries of the work directory in the backup. */
  workEntries: string[];
  /** Files that changed while they were read; their copy may be incomplete. */
  changedFiles: string[];
}

/**
 * Copies a SQLite database, including what is still in its WAL, while other
 * connections use it.
 *
 * @param source - The live database
 * @param target - The file to create
 * @throws When the copy is damaged
 */
function snapshotDatabase(source: string, target: string): void {
  const live = new Database(source, { readwrite: true, create: false });
  try {
    live.run("PRAGMA busy_timeout = 10000");
    live.run("VACUUM INTO ?", [target]);
  } finally {
    live.close();
  }
  const copy = new Database(target, { readonly: true });
  try {
    const check = copy.query<{ quick_check: string }, []>("PRAGMA quick_check").get()?.quick_check;
    if (check !== "ok") throw new Error(`The copy of ${source} is damaged: ${check}`);
  } finally {
    copy.close();
  }
}

/**
 * Reads the timestamp of the newest migration a database has.
 *
 * @param path - A `palim.db`
 * @returns The migration timestamp
 */
function readSchemaVersion(path: string): number {
  const db = new Database(path, { readonly: true });
  try {
    const row = db.query<{ v: number | null }, []>("SELECT MAX(created_at) AS v FROM __drizzle_migrations").get();
    return Number(row?.v ?? 0);
  } finally {
    db.close();
  }
}

/**
 * Creates a backup. It appears under its final name only once it is complete.
 *
 * @param options - Directories, further entries and version
 * @returns Where the backup is, and which files changed meanwhile
 * @throws When there is no database, a path or an entry is not allowed, or a step fails
 */
export async function createBackup(options: CreateBackupOptions): Promise<CreateBackupResult> {
  const { dataDir, workDir, include = [], palimVersion, now = new Date() } = options;
  const defaultOut = join(dataDir, BACKUPS_FOLDER);
  const outDir = options.outDir ?? defaultOut;

  for (const db of [APP_DB, QUEUE_DB]) {
    if (!existsSync(join(dataDir, db))) throw new Error(`No ${db} in ${dataDir}. Has Palim been started before?`);
  }
  if (isPathInside(outDir, workDir)) {
    throw new Error(`Backups must not be inside the work directory (${workDir}): the agent could read them.`);
  }
  if (isPathInside(outDir, dataDir) && !isPathInside(outDir, defaultOut)) {
    throw new Error(`Inside the data directory, backups can only go to ${defaultOut}.`);
  }
  const present = existsSync(workDir) ? readdirSync(workDir) : [];
  for (const name of include) {
    if (!present.includes(name)) {
      throw new Error(`--include: there is no "${name}" directly in the work directory (${workDir}).`);
    }
    if (name.startsWith(WORK_ASIDE_PREFIX) || name.startsWith(STAGING_PREFIX)) {
      throw new Error(`--include: "${name}" was left by a restore and can't be backed up.`);
    }
  }
  const workEntries = present.filter((name) => name === WORKFLOWS_FOLDER || include.includes(name)).sort();

  const path = join(outDir, `palim-backup-${fileTimestamp(now)}`);
  if (existsSync(path)) throw new Error(`${path} already exists.`);
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const partial = mkdtempSync(join(outDir, ".partial-"));
  try {
    const snapshots = join(partial, "snapshots");
    mkdirSync(snapshots);
    // The queue first: a run without its newest job is recovered at boot, a job without its run is not.
    snapshotDatabase(join(dataDir, QUEUE_DB), join(snapshots, QUEUE_DB));
    snapshotDatabase(join(dataDir, APP_DB), join(snapshots, APP_DB));
    const schemaVersion = readSchemaVersion(join(snapshots, APP_DB));

    const folders = DATA_FOLDERS.filter((folder) => existsSync(join(dataDir, folder)));
    const dataArchive = join(partial, DATA_ARCHIVE);
    const changedData = await runTar([
      "-czf",
      dataArchive,
      "-C",
      snapshots,
      QUEUE_DB,
      APP_DB,
      ...(folders.length > 0 ? ["-C", dataDir, ...folders] : []),
    ]);
    rmSync(snapshots, { recursive: true });

    const workArchive = join(partial, WORK_ARCHIVE);
    mkdirSync(workDir, { recursive: true });
    // Names come from a file: some may start with "-", and the list may be empty.
    const list = join(partial, "entries");
    await Bun.write(list, workEntries.map((name) => `./${name}\n`).join(""));
    const changedWork = await runTar(["-czf", workArchive, "-C", workDir, "-T", list]);
    rmSync(list);

    const manifest: BackupManifest = {
      format: BACKUP_FORMAT,
      createdAt: now.toISOString(),
      palimVersion,
      schemaVersion,
      workEntries,
      sha256: { [DATA_ARCHIVE]: await sha256File(dataArchive), [WORK_ARCHIVE]: await sha256File(workArchive) },
    };
    await Bun.write(join(partial, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    for (const file of [MANIFEST_FILE, DATA_ARCHIVE, WORK_ARCHIVE]) chmodSync(join(partial, file), 0o600);
    renameSync(partial, path);
    return { path, workEntries, changedFiles: [...changedData, ...changedWork] };
  } catch (err) {
    rmSync(partial, { recursive: true, force: true });
    throw err;
  }
}
