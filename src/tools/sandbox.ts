import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Type } from "@sinclair/typebox";
import {
  Bash,
  type CommandContext,
  defineCommand,
  type ExecResult,
  InMemoryFs,
  MountableFs,
  OverlayFs,
  ReadWriteFs,
} from "just-bash";
import type { PresentEntry } from "../../shared/present";
import { WORK_DIR } from "../config";
import { buildPresentCommand } from "../present";
import { parseSkillMd } from "../skills/frontmatter";
import { createCommand } from "../utils/command";
import { SANDBOX_HOME_DIR, SANDBOX_WORK_DIR } from "./sandboxPaths";
import type { SkillEntry } from "./skillEntry";

export type { SkillEntry } from "./skillEntry";

/**
 * Largest file the work-dir filesystem reads at once (sandbox and workflow
 * steps). just-bash defaults to 10 MB, which phone photos and scanned PDFs
 * easily exceed.
 */
export const WORK_DIR_MAX_FILE_READ_BYTES = 100 * 1024 * 1024;

const SANDBOX_SKILLS_DIR = "/skills" as const;

/** Pending or settled result of {@link primeFileHandles}, shared by all shells. */
let fileHandlesPrimed: Promise<void> | undefined;

/**
 * Opens and closes one `node:fs/promises` file handle outside any sandbox
 * execution, once per process.
 *
 * Bun 1.4 creates a `FinalizationRegistry` for file handles on first use and
 * reuses it afterwards. just-bash's defense-in-depth blocks that constructor
 * while a command runs, so if the first handle is opened inside `exec`, every
 * open fails for the rest of the process (reported as `ENOENT` / `EIO`, after
 * `O_TRUNC` already emptied the file on writes).
 *
 * @returns Resolves once a handle has been opened and closed
 */
function primeFileHandles(): Promise<void> {
  fileHandlesPrimed ??= open(import.meta.path, "r").then((handle) => handle.close());
  return fileHandlesPrimed;
}

/** A registered shell program entry. */
interface ProgramEntry {
  name: string;
  callback: (args: string[], ctx: CommandContext) => Promise<ExecResult>;
}

/** Module-level registry of programs keyed by skill name. */
const programRegistry = new Map<string, ProgramEntry[]>();

/**
 * Registers a program associated with a specific skill. Only shells
 * created with that skill in their skill list will have this program.
 *
 * @param name - Program name (bare name or absolute path)
 * @param callback - The program handler
 * @param skillName - The skill this program belongs to
 */
export function registerProgram(
  name: string,
  callback: (args: string[], ctx: CommandContext) => Promise<ExecResult>,
  skillName: string,
): void {
  let entries = programRegistry.get(skillName);
  if (!entries) {
    entries = [];
    programRegistry.set(skillName, entries);
  }
  entries.push({ name, callback });
}

/**
 * Lists the programs a skill's scripts have registered so far.
 *
 * @param skillName - The skill the programs belong to
 * @returns The program names, without duplicates, in registration order
 */
export function registeredProgramNames(skillName: string): string[] {
  return [...new Set((programRegistry.get(skillName) ?? []).map((entry) => entry.name))];
}

/**
 * Resolves a skill name to its virtual SKILL.md path inside the sandbox,
 * rejecting traversal attempts.
 *
 * @param name - The skill name from user input
 * @returns The resolved virtual path to the skill's SKILL.md
 * @throws {Error} If the resolved path escapes the skills directory
 */
function resolveSkillPath(name: string): string {
  const resolved = resolve(SANDBOX_SKILLS_DIR, name, "SKILL.md");
  if (!resolved.startsWith(`${SANDBOX_SKILLS_DIR}`)) {
    throw new Error("Invalid skill name: path traversal detected.");
  }
  return resolved;
}

/**
 * Registers core built-in programs onto a shell instance.
 * The `skill` command operates on the shell's virtual filesystem so it
 * only sees skills that have been mounted for this shell.
 *
 * @param sh - The shell to register programs on
 */
function registerCorePrograms(sh: Bash): void {
  const ReadSkillSchema = Type.Object({
    name: Type.String({ minLength: 1, description: "Skill name to read" }),
  });

  // Disabled for now
  // const WriteSkillSchema = Type.Object({
  //   name: Type.String({ minLength: 1, description: "Skill name to create or update" }),
  // });

  const shellFs = sh.fs;

  sh.registerCommand(
    defineCommand(
      "skill",
      createCommand({
        name: "skill",
        description: "Manage agent skills.",
        subcommands: [
          {
            name: "read",
            description: "Read a skill's SKILL.md contents",
            schema: ReadSkillSchema,
            handler: async (_ctx, args) => {
              const { name } = args.validated<{ name: string }>()!;

              let skillPath: string;
              try {
                skillPath = resolveSkillPath(name);
              } catch {
                return { exitCode: 1, stdout: "", stderr: "Error: Invalid skill name." };
              }

              try {
                const content = await shellFs.readFile(skillPath);
                return { exitCode: 0, stdout: content, stderr: "" };
              } catch {
                return { exitCode: 1, stdout: "", stderr: `Skill '${name}' not found.` };
              }
            },
          },
          // Disabled for now
          // {
          //   name: "write",
          //   description: "Create or update a skill's SKILL.md (content via stdin)",
          //   schema: WriteSkillSchema,
          //   handler: async (ctx, args) => {
          //     const { name } = args.validated<{ name: string }>()!;
          //     const content = decodeBytesToUtf8(ctx.stdin).trim();

          //     if (!content) {
          //       return { exitCode: 1, stdout: "", stderr: "Error: No content provided. Pipe content via stdin." };
          //     }

          //     let skillPath: string;
          //     try {
          //       skillPath = resolveSkillPath(name);
          //     } catch {
          //       return { exitCode: 1, stdout: "", stderr: "Error: Invalid skill name." };
          //     }

          //     try {
          //       await shellFs.writeFile(skillPath, content);
          //       return { exitCode: 0, stdout: `Skill '${name}/SKILL.md' written successfully.`, stderr: "" };
          //     } catch (err) {
          //       return { exitCode: 1, stdout: "", stderr: `Failed to write skill: ${err}` };
          //     }
          //   },
          // },
          {
            name: "list",
            description: "List all available skills",
            handler: async () => {
              try {
                const entries = await shellFs.readdir(SANDBOX_SKILLS_DIR);
                const skills: Array<{ name: string; description: string }> = [];

                for (const entry of entries) {
                  const skillMdPath = join(SANDBOX_SKILLS_DIR, entry, "SKILL.md");
                  try {
                    const content = await shellFs.readFile(skillMdPath);
                    const parsed = parseSkillMd(content);
                    if (
                      !parsed.error &&
                      typeof parsed.frontmatter.name === "string" &&
                      typeof parsed.frontmatter.description === "string"
                    ) {
                      skills.push({
                        name: parsed.frontmatter.name,
                        description: parsed.frontmatter.description,
                      });
                    }
                  } catch {
                    // Skip entries without a valid SKILL.md
                  }
                }

                if (skills.length === 0) {
                  return { exitCode: 0, stdout: "No skills found.", stderr: "" };
                }

                skills.sort((a, b) => a.name.localeCompare(b.name));
                const maxName = Math.max(...skills.map((s) => s.name.length));
                const lines = skills.map((s) => {
                  const padded = s.name.padEnd(maxName + 2);
                  return `  ${padded}${s.description}`;
                });

                return { exitCode: 0, stdout: `Skills:\n${lines.join("\n")}`, stderr: "" };
              } catch (err) {
                return { exitCode: 1, stdout: "", stderr: `Failed to list skills: ${err}` };
              }
            },
          },
        ],
      }),
    ),
  );
}

/** Each shell's buffer of cards shown by `present` and not yet returned by `exec`. */
const presentBuffers = new WeakMap<Bash, PresentEntry[]>();

/**
 * Takes the cards a shell's `present` program recorded since the last call,
 * emptying the buffer. The `exec` tool calls it after every command, so the
 * cards land in that command's tool result.
 *
 * @param shell - A shell created by {@link createShell}
 * @returns The recorded entries, oldest first (`[]` for other shells)
 */
export function takePresentedEntries(shell: Bash): PresentEntry[] {
  const buffer = presentBuffers.get(shell);
  if (!buffer || buffer.length === 0) return [];
  return buffer.splice(0, buffer.length);
}

/** Options for creating a scoped shell instance. */
export interface CreateShellOptions {
  /** Skill names to mount in this shell. Only these skills' programs will be available. */
  skills: string[];
  /** Resolves a skill name to its {@link SkillEntry}, or undefined if not found. */
  resolveSkill: (name: string) => SkillEntry | undefined;
  /**
   * Override the host work directory mounted into the sandbox.
   * Defaults to the global `WORK_DIR` from config when not specified.
   * Useful for tests and REPL sessions that need isolated workspaces.
   */
  workDir?: string;
}

/**
 * Creates a new, fully-configured {@link Bash} instance scoped to the
 * requested skills.
 *
 * Each instance has its own isolated environment with the work directory
 * mounted and only the requested skills' directories and programs available.
 *
 * @param options - Shell configuration with skill list and resolver
 * @returns A fresh, ready-to-use Bash instance
 */
export async function createShell(options: CreateShellOptions): Promise<Bash> {
  const agentWorkDir = SANDBOX_WORK_DIR;

  const hostWorkDir = options.workDir ?? WORK_DIR;

  await primeFileHandles();

  const basefs = new InMemoryFs();
  basefs.mkdirSync("/tmp", { recursive: true });

  const fs = new MountableFs({ base: basefs });
  fs.mount(agentWorkDir, new ReadWriteFs({ root: hostWorkDir, maxFileReadSize: WORK_DIR_MAX_FILE_READ_BYTES }));

  // Resolve all skills upfront (fail-fast on missing skills)
  const resolvedSkills = options.skills.map((name) => {
    const skill = options.resolveSkill(name);
    if (!skill) {
      throw new Error(`Skill "${name}" not found in registry`);
    }
    return { name, skill };
  });

  // Mount each skill's directory into the virtual filesystem
  for (const { name, skill } of resolvedSkills) {
    fs.mount(join(SANDBOX_SKILLS_DIR, name), new OverlayFs({ root: skill.directory, readOnly: true, mountPoint: "/" }));
  }

  const sh = new Bash({
    fs,
    cwd: agentWorkDir,
    env: { HOME: SANDBOX_HOME_DIR },
  });

  registerCorePrograms(sh);

  const presentBuffer: PresentEntry[] = [];
  presentBuffers.set(sh, presentBuffer);
  sh.registerCommand(defineCommand("present", buildPresentCommand(presentBuffer)));

  // Register programs belonging to the requested skills
  for (const { name } of resolvedSkills) {
    const entries = programRegistry.get(name);
    if (entries) {
      for (const entry of entries) {
        sh.registerCommand(defineCommand(entry.name, entry.callback));
      }
    }
  }

  return sh;
}
