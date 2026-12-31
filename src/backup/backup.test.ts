import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { schema } from "@src/db";
import { SecretVault } from "@src/secrets/vault";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { createBackup } from "./createBackup";
import { DATA_ARCHIVE, MANIFEST_FILE } from "./format";
import { type RestoreBackupOptions, restoreBackup } from "./restoreBackup";

const KEY = { key: Buffer.alloc(32, 1), legacyKeys: [] };
const OTHER_KEY = { key: Buffer.alloc(32, 2), legacyKeys: [] };
const NEWEST = Number.MAX_SAFE_INTEGER;

let root: string;
let dataDir: string;
let workDir: string;
let live: Database[];

const text = (path: string) => Bun.file(path).text();
const backup = (options: Partial<Parameters<typeof createBackup>[0]> = {}) =>
  createBackup({ dataDir, workDir, palimVersion: "1.2.3", ...options });
const restore = (backupPath: string, options: Partial<RestoreBackupOptions> = {}) =>
  restoreBackup({ backupPath, dataDir, workDir, masterKey: KEY, supportedSchemaVersion: NEWEST, ...options });

/** Closes the connections that stand for a running Palim. */
function stopPalim(): void {
  for (const db of live.splice(0)) db.close();
}

/** Runs one query on a database file. */
function query(file: string, sql: string): unknown[] {
  const db = new Database(join(dataDir, file), { readonly: true });
  try {
    return db.query(sql).values().flat();
  } finally {
    db.close();
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "palim-backup-"));
  dataDir = join(root, "data");
  workDir = join(root, "work");
  mkdirSync(join(dataDir, "extensions/demo"), { recursive: true });
  mkdirSync(join(dataDir, "ext-ui"));
  mkdirSync(join(workDir, "workflows"), { recursive: true });
  mkdirSync(join(workDir, "mp3"));
  await Bun.write(join(dataDir, "extensions/demo/index.ts"), "demo");
  await Bun.write(join(dataDir, "ext-ui/built.js"), "built");
  await Bun.write(join(workDir, "workflows/a.json5"), "original");
  await Bun.write(join(workDir, "-odd name.txt"), "odd");
  await Bun.write(join(workDir, "mp3/song.mp3"), "song");
  symlinkSync("missing", join(workDir, "dangling"));

  // Drizzle keeps its statements, and so the file, open after close(). It fills a
  // seed database, and the "live" one is a copy of that.
  const seed = new Database(join(root, "seed.db"), { create: true });
  const db = drizzle(seed, { schema });
  migrate(db, { migrationsFolder: resolve(import.meta.dir, "../../drizzle") });
  const vault = await SecretVault.create({ database: db, masterKey: KEY.key });
  await vault.bulkUpsert("global", { TOKEN: "s3cret" }, ["*"]);
  seed.run("VACUUM INTO ?", [join(dataDir, "palim.db")]);
  seed.close();
  const app = new Database(join(dataDir, "palim.db"));
  app.run("PRAGMA journal_mode = WAL");
  app.run("INSERT INTO global_variables (variable_key, value, created_at, updated_at) VALUES ('v', 'before', 0, 0)");

  const queue = new Database(join(dataDir, "bunqueue.db"), { create: true });
  queue.run("PRAGMA journal_mode = WAL");
  queue.run("CREATE TABLE jobs (id TEXT PRIMARY KEY, state TEXT)");
  queue.run("CREATE TABLE cron_jobs (name TEXT)");
  queue.run(
    "INSERT INTO jobs VALUES ('done', 'completed'), ('next', 'waiting'), ('now', 'active'), ('later', 'delayed')",
  );
  queue.run("INSERT INTO cron_jobs VALUES ('daily')");
  live = [app, queue];
});

afterEach(() => {
  stopPalim();
  rmSync(root, { recursive: true, force: true });
});

describe("backup and restore", () => {
  test("brings back databases, extensions and work files, and keeps the previous data", async () => {
    // The connections are open and the rows still in the WAL, like under a running Palim.
    const { path, changedFiles } = await backup();
    expect(changedFiles).toEqual([]);
    expect(readdirSync(path).sort()).toEqual(["data.tar.gz", "manifest.json", "work.tar.gz"]);
    expect(statSync(join(path, DATA_ARCHIVE)).mode & 0o777).toBe(0o600);

    live[0]?.run("UPDATE global_variables SET value = 'after'");
    stopPalim();
    await Bun.write(join(workDir, "workflows/a.json5"), "changed");
    await Bun.write(join(workDir, "workflows/new.json5"), "new");
    await Bun.write(join(workDir, "-odd name.txt"), "newer");
    await Bun.write(join(dataDir, "extensions/demo/index.ts"), "changed");

    const { previous, droppedJobs } = await restore(path);

    expect(query("palim.db", "SELECT value FROM global_variables")).toEqual(["before"]);
    expect(await text(join(dataDir, "extensions/demo/index.ts"))).toBe("demo");
    expect(await text(join(workDir, "workflows/a.json5"))).toBe("original");
    expect(existsSync(join(workDir, "workflows/new.json5"))).toBe(false);
    // Not in the backup, so not touched.
    expect(await text(join(workDir, "-odd name.txt"))).toBe("newer");

    expect(droppedJobs).toBe(3);
    expect(query("bunqueue.db", "SELECT id FROM jobs")).toEqual(["done"]);
    expect(query("bunqueue.db", "SELECT name FROM cron_jobs")).toEqual(["daily"]);

    const [previousData = "", previousWork = ""] = previous;
    expect(await text(join(previousWork, "workflows/new.json5"))).toBe("new");
    expect(existsSync(join(previousData, "palim.db"))).toBe(true);
    expect(readdirSync(dataDir).some((name) => name.startsWith(".restoring-"))).toBe(false);
  });

  test("restores into an empty installation", async () => {
    const { path } = await backup({ outDir: join(root, "elsewhere") });
    stopPalim();
    rmSync(dataDir, { recursive: true });
    rmSync(workDir, { recursive: true });

    const { previous } = await restore(path);

    expect(previous).toEqual([]);
    expect(query("palim.db", "SELECT value FROM global_variables")).toEqual(["before"]);
    expect(await text(join(workDir, "workflows/a.json5"))).toBe("original");
  });

  test("backs up further entries on request, whatever they are called", async () => {
    const { path, workEntries } = await backup({ include: ["-odd name.txt", "dangling"] });
    expect(workEntries).toEqual(["-odd name.txt", "dangling", "workflows"]);
    stopPalim();
    await Bun.write(join(workDir, "-odd name.txt"), "newer");
    rmSync(join(workDir, "dangling"));
    await Bun.write(join(workDir, "mp3/song.mp3"), "newer song");

    await restore(path);

    expect(await text(join(workDir, "-odd name.txt"))).toBe("odd");
    expect(readdirSync(workDir)).toContain("dangling");
    expect(await text(join(workDir, "mp3/song.mp3"))).toBe("newer song");
  });

  test("a missing work directory works", async () => {
    rmSync(workDir, { recursive: true });
    const { path } = await backup();
    stopPalim();
    await restore(path);
    expect(readdirSync(workDir)).toEqual([]);
  });

  test("keeps unfinished jobs on request, and signs everybody out", async () => {
    live[0]?.run("PRAGMA foreign_keys = OFF");
    live[0]?.run(
      "INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES ('u', 'u', 'x', 0, 0)",
    );
    live[0]?.run(
      "INSERT INTO user_sessions (id, user_id, token_hash, created_at, expires_at, last_used_at) VALUES ('s', 'u', 'h', 0, 9, 0)",
    );
    const { path } = await backup();
    stopPalim();

    const { droppedJobs } = await restore(path, { keepJobs: true });

    expect(droppedJobs).toBe(0);
    expect(query("bunqueue.db", "SELECT COUNT(*) FROM jobs")).toEqual([4]);
    expect(query("palim.db", "SELECT COUNT(*) FROM users")).toEqual([1]);
    expect(query("palim.db", "SELECT COUNT(*) FROM user_sessions")).toEqual([0]);
  });
});

describe("restore refuses and changes nothing", () => {
  let path: string;

  beforeEach(async () => {
    ({ path } = await backup());
    await Bun.write(join(workDir, "workflows/a.json5"), "current");
  });

  afterEach(async () => {
    expect(await text(join(workDir, "workflows/a.json5"))).toBe("current");
    expect(readdirSync(dataDir).filter((name) => name.includes("restor"))).toEqual([]);
    expect(readdirSync(workDir).filter((name) => name.includes("restor"))).toEqual([]);
  });

  test("while Palim runs", async () => {
    await expect(restore(path)).rejects.toThrow("is in use");
  });

  test("with another or no vault key, unless the secrets are discarded", async () => {
    stopPalim();
    await expect(restore(path, { masterKey: OTHER_KEY })).rejects.toThrow("does not match");
    await expect(restore(path, { masterKey: undefined })).rejects.toThrow("no vault key");
  });

  test("a damaged archive", async () => {
    stopPalim();
    await Bun.write(join(path, DATA_ARCHIVE), "broken");
    await expect(restore(path)).rejects.toThrow("damaged");
  });

  test("a backup from a newer Palim, and a folder that is no backup", async () => {
    stopPalim();
    await expect(restore(path, { supportedSchemaVersion: 1 })).rejects.toThrow("newer Palim (1.2.3)");
    await expect(restore(root)).rejects.toThrow(MANIFEST_FILE);
  });

  // Moving a folder needs write permission on it, which root always has.
  test.skipIf(process.getuid?.() === 0)("when swapping the data fails half way", async () => {
    stopPalim();
    chmodSync(join(workDir, "workflows"), 0o500);
    try {
      await expect(restore(path)).rejects.toThrow("EACCES");
    } finally {
      chmodSync(join(workDir, "workflows"), 0o700);
    }
    // The databases had already been moved and are back.
    expect(query("palim.db", "SELECT value FROM global_variables")).toEqual(["before"]);
    expect(existsSync(join(dataDir, "extensions/demo/index.ts"))).toBe(true);
  });
});

test("--discard-secrets restores everything except the secrets", async () => {
  const { path } = await backup();
  stopPalim();
  await restore(path, { masterKey: OTHER_KEY, discardSecrets: true });
  expect(query("palim.db", "SELECT COUNT(*) FROM secrets_vault")).toEqual([0]);
  expect(query("palim.db", "SELECT value FROM global_variables")).toEqual(["before"]);
  expect(query("palim.db", "SELECT key FROM app_config WHERE key = 'secrets.vaultCanary'")).toEqual([]);
});

describe("createBackup refuses", () => {
  test("a target the agent could read, or one that would contain itself", async () => {
    await expect(backup({ outDir: join(workDir, "backups") })).rejects.toThrow("the agent could read them");
    await expect(backup({ outDir: join(dataDir, "extensions") })).rejects.toThrow("Inside the data directory");
  });

  test("entries that are missing, paths, patterns, or left by a restore", async () => {
    mkdirSync(join(workDir, ".before-restore-1"));
    for (const name of ["missing", "mp3/song.mp3", "*", "..", "", ".before-restore-1"]) {
      await expect(backup({ include: [name] })).rejects.toThrow("--include");
    }
  });

  test("a data directory without databases, and leaves nothing behind", async () => {
    await expect(backup({ dataDir: join(root, "empty") })).rejects.toThrow("No palim.db");
    expect(existsSync(join(root, "empty"))).toBe(false);
  });
});
