import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadSkillScripts } from "@src/skills/loader";
import type { SkillEntry } from "@src/tools/sandbox";

const tmp = mkdtempSync(path.join(tmpdir(), "palim-skill-loader-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Absolute path of the sandbox module, for a script that imports `registerProgram` itself. */
const SANDBOX = path.resolve(import.meta.dir, "../tools/sandbox.ts");

/**
 * Writes a skill with the given scripts and returns its entry.
 *
 * @param name - Skill name (unique per test, the program registry is global)
 * @param scripts - File name to source of each script
 * @returns The skill entry, as discovery would build it
 */
async function skill(name: string, scripts: Record<string, string>): Promise<SkillEntry> {
  const directory = path.join(tmp, name);
  await Bun.write(path.join(directory, "SKILL.md"), `---\nname: ${name}\ndescription: test\n---\n`);
  for (const [file, source] of Object.entries(scripts)) await Bun.write(path.join(directory, "scripts", file), source);
  return { name, directory, frontmatter: { name, description: "test" }, extensionName: "test", programNames: [] };
}

describe("loadSkillScripts", () => {
  test("records the programs each skill's scripts register", async () => {
    const viaContext = await skill("loader-test-ctx", {
      "a.ts": `export function registerSkill(skill, ctx) {
        const run = async () => ({ exitCode: 0, stdout: "", stderr: "" });
        ctx.registerProgram("alpha", run, skill);
        ctx.registerProgram("beta", run, skill);
        ctx.registerProgram("alpha", run, skill);
      }`,
    });
    const viaImport = await skill("loader-test-import", {
      "b.ts": `import { registerProgram } from ${JSON.stringify(SANDBOX)};
      export function registerSkill(skill) {
        registerProgram("gamma", async () => ({ exitCode: 0, stdout: "", stderr: "" }), skill);
      }`,
    });
    const noScripts = await skill("loader-test-none", {});

    await loadSkillScripts(
      new Map([
        [viaContext.name, viaContext],
        [viaImport.name, viaImport],
        [noScripts.name, noScripts],
      ]),
      tmp,
    );

    expect(viaContext.programNames).toEqual(["alpha", "beta"]);
    expect(viaImport.programNames).toEqual(["gamma"]);
    expect(noScripts.programNames).toEqual([]);
  });
});
