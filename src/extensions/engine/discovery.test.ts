/**
 * Tests for extension discovery across several directories.
 */

import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { discoverExtensions, getDiscoveredModulePath } from "./discovery";

const root = await mkdtemp(path.join(tmpdir(), "palim-discovery-"));

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Writes a minimal extension module named `name` into `dir/<folder>/index.ts`. */
async function writeExtension(dir: string, folder: string, name: string, version: string): Promise<void> {
  await mkdir(path.join(dir, folder), { recursive: true });
  await writeFile(
    path.join(dir, folder, "index.ts"),
    `export default { manifest: { name: ${JSON.stringify(name)}, version: ${JSON.stringify(version)} }, async initialize() {}, async shutdown() {} };\n`,
  );
}

describe("discoverExtensions", () => {
  test("keeps the first extension of a name and skips later copies", async () => {
    const builtin = path.join(root, "builtin");
    const external = path.join(root, "external");
    await writeExtension(builtin, "error-workflow", "error-workflow", "1.1.0");
    await writeExtension(external, "error-workflow", "error-workflow", "1.0.1");
    await writeExtension(external, "other", "other", "1.0.0");

    const found = await discoverExtensions([builtin, external]);

    expect(found.map((e) => `${e.manifest.name}@${e.manifest.version}`)).toEqual([
      "error-workflow@1.1.0",
      "other@1.0.0",
    ]);
    expect(getDiscoveredModulePath(found[0]!)).toBe(path.join(builtin, "error-workflow", "index.ts"));
  });
});
