/**
 * Layout of a backup and the helpers both directions share.
 *
 * A backup is a directory `palim-backup-<timestamp>/`:
 *
 * - `manifest.json` - what the backup holds, with a SHA-256 per archive
 * - `data.tar.gz` - database snapshots and the persistent folders of `DATA_DIR`
 * - `work.tar.gz` - the workflow files, and further entries of the work
 *   directory on request
 *
 * The rest of the work directory can be large and holds the user's own files,
 * so backing it up is left to them. A backup never holds `.env`, `.env.keys` or the vault master key.
 *
 * @module
 */

import { type Static, Type } from "@sinclair/typebox";

/** Version of the backup layout; raised when an older Palim could not read it. */
export const BACKUP_FORMAT = 1;

/** File names inside a backup directory. */
export const MANIFEST_FILE = "manifest.json";
/** Archive with the contents of `DATA_DIR`. */
export const DATA_ARCHIVE = "data.tar.gz";
/** Archive with entries of `AGENT_WORK_DIR`. */
export const WORK_ARCHIVE = "work.tar.gz";

/** Main database: users, runs, approved workflow versions, vault, tables. */
export const APP_DB = "palim.db";
/** Queue database: jobs and schedules. */
export const QUEUE_DB = "bunqueue.db";

/** Folders of `DATA_DIR` that cannot be rebuilt. Compiled UIs (`ext-ui`) can. */
export const DATA_FOLDERS = ["extensions", "extension-hub", "portal-uploads"] as const;

/** Entry of the work directory that is always backed up: without its file, an approved workflow does not start. */
export const WORKFLOWS_FOLDER = "workflows";

/** Folder in `DATA_DIR` that holds backups by default. */
export const BACKUPS_FOLDER = "backups";

/** Prefix of the folder a restore moves replaced entries of the work directory to. */
export const WORK_ASIDE_PREFIX = ".before-restore-";
/** Prefix of the folder a restore moves the previous contents of `DATA_DIR` to. */
export const DATA_ASIDE_PREFIX = "before-restore-";
/** Prefix of the folder a restore unpacks to before anything is replaced. */
export const STAGING_PREFIX = ".restoring-";

const Sha256 = Type.String({ pattern: "^[0-9a-f]{64}$" });

/** Schema of `manifest.json`. */
export const BackupManifestSchema = Type.Object({
  format: Type.Integer(),
  createdAt: Type.String(),
  palimVersion: Type.String(),
  /** Timestamp of the newest database migration, which decides compatibility. */
  schemaVersion: Type.Integer(),
  /** Entries of the work directory in the backup; a restore replaces only these. */
  workEntries: Type.Array(Type.String()),
  sha256: Type.Object({ [DATA_ARCHIVE]: Sha256, [WORK_ARCHIVE]: Sha256 }),
});

/** Contents of `manifest.json`. */
export type BackupManifest = Static<typeof BackupManifestSchema>;

/** The two directories a backup covers. */
export interface PalimDirs {
  /** Resolved `DATA_DIR`. */
  dataDir: string;
  /** Resolved `AGENT_WORK_DIR`. */
  workDir: string;
}

/**
 * Formats a time for file names, e.g. `20270104-083000` (UTC).
 *
 * @param now - The time
 * @returns The sortable timestamp
 */
export function fileTimestamp(now: Date): string {
  return now.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
}

/**
 * Computes the SHA-256 of a file without loading it into memory.
 *
 * @param path - File to hash
 * @returns The hex digest
 */
export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

/** What GNU tar reports, with exit code 1, when files change under a running server. */
const CHANGED_WHILE_READING = /file changed as we read it|File removed before we read it/;

/**
 * Runs `tar`.
 *
 * @param args - Arguments
 * @returns Messages about files that changed while they were read
 * @throws When tar is missing or fails for any other reason
 */
export async function runTar(args: string[]): Promise<string[]> {
  const proc = Bun.spawn(["tar", ...args], {
    // The messages above are only recognized untranslated.
    env: { ...process.env, LC_ALL: "C" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const [stderr, exitCode] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
  if (exitCode === 0) return [];
  const lines = stderr.split("\n").filter((line) => line.trim() !== "");
  if (exitCode === 1 && lines.length > 0 && lines.every((line) => CHANGED_WHILE_READING.test(line))) return lines;
  throw new Error(`tar failed with exit code ${exitCode}: ${stderr.trim()}`);
}
