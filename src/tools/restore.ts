/**
 * CLI that restores a backup made with `bun run backup`. Palim must be stopped.
 *
 * Usage: bun run restore <backup directory> [--keep-jobs] [--discard-secrets]
 *
 * @module
 */

import "@dotenvx/dotenvx/config";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { deriveMasterKey } from "@src/app/secretFactory";
import { restoreBackup } from "@src/backup/restoreBackup";
import { DATA_DIR, PROJECT_DIR, WORK_DIR } from "@src/config";

const USAGE = "Usage: bun run restore <backup directory> [--keep-jobs] [--discard-secrets]";

if (import.meta.main) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        "keep-jobs": { type: "boolean" },
        "discard-secrets": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
    const [backup] = positionals;
    if (values.help) {
      console.log(USAGE);
    } else if (!backup || positionals.length > 1) {
      throw new Error(USAGE);
    } else {
      const journal: { entries: { when: number }[] } = await Bun.file(
        join(PROJECT_DIR, "drizzle/meta/_journal.json"),
      ).json();
      const { manifest, droppedJobs, previous } = await restoreBackup({
        backupPath: resolve(backup),
        dataDir: DATA_DIR,
        workDir: WORK_DIR,
        masterKey: await deriveMasterKey(),
        supportedSchemaVersion: Math.max(...journal.entries.map((entry) => entry.when)),
        keepJobs: values["keep-jobs"],
        discardSecrets: values["discard-secrets"],
      });
      console.log(`Restored the backup of ${manifest.createdAt} (Palim ${manifest.palimVersion}).`);
      if (droppedJobs > 0) console.log(`Dropped ${droppedJobs} job(s) that had not finished.`);
      console.log(`Replaced in the work directory: ${manifest.workEntries.join(", ") || "nothing"}`);
      if (previous.length > 0) {
        console.log(`The previous data was kept. Delete it once everything works:\n  ${previous.join("\n  ")}`);
      }
      console.log("Start Palim now. Everybody has to sign in again, with the password from the time of the backup.");
    }
  } catch (err) {
    console.error(`Restore failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
