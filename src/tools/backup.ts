/**
 * CLI that backs up the databases, installed extensions and workflow files.
 * Palim may keep running.
 *
 * Usage: bun run backup [--out <directory>] [--include <name>]...
 *
 * @module
 */

import "@dotenvx/dotenvx/config";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { createBackup } from "@src/backup/createBackup";
import { DATA_DIR, WORK_DIR } from "@src/config";
import pkg from "../../package.json";

const USAGE = "Usage: bun run backup [--out <directory>] [--include <name in the work directory>]...";

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        out: { type: "string" },
        include: { type: "string", multiple: true },
        help: { type: "boolean", short: "h" },
      },
    });
    if (values.help) {
      console.log(USAGE);
    } else {
      const { path, workEntries, changedFiles } = await createBackup({
        dataDir: DATA_DIR,
        workDir: WORK_DIR,
        outDir: values.out ? resolve(values.out) : undefined,
        include: values.include,
        palimVersion: pkg.version,
      });
      console.log(`Backup created: ${path}`);
      if (changedFiles.length > 0) {
        console.log(`Changed while they were read, so their copy may be incomplete:\n  ${changedFiles.join("\n  ")}`);
      }
      console.log("\nNot in this backup, so back them up yourself:");
      console.log("- .env, .env.keys and SECRETS_MASTER_KEY. Without the vault key, the secrets cannot be read again.");
      console.log(`- ${WORK_DIR}, except: ${workEntries.join(", ") || "nothing"}`);
    }
  } catch (err) {
    console.error(`Backup failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
