import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PresentEntry } from "@shared/present";
import { Type } from "@sinclair/typebox";
import { createSandboxTools } from "@src/tools/file";
import { createShell } from "@src/tools/sandbox";
import type { CommandContext } from "just-bash";
import { buildPresentCommand, CARD_SHOWN_HINT, presentHelp, presentPromptSection } from "./command";
import { registerPresentType } from "./registry";

const ctx = {} as CommandContext;
let unregister: (() => void)[] = [];

beforeEach(() => {
  unregister = [
    registerPresentType("thing", {
      description: "A thing.",
      refHint: "<name>",
      validate: (ref) => (ref === "missing" ? `thing "missing" does not exist` : undefined),
      summarize: (ref) => `Thing ${ref}`,
    }),
    registerPresentType("plan", {
      description: "A proposed plan.",
      refHint: "<name>",
      dataSchema: Type.Object({ cron: Type.String() }, { additionalProperties: false }),
      summarize: (ref, data) => `Plan ${ref} at ${data?.cron}`,
    }),
  ];
});

afterEach(() => {
  for (const off of unregister) off();
});

describe("present", () => {
  test("records an entry and prints only the summary", async () => {
    const buffer: PresentEntry[] = [];
    const result = await buildPresentCommand(buffer)(["thing", "alpha"], ctx);
    expect(result).toEqual({ exitCode: 0, stdout: `Card shown: Thing alpha\n${CARD_SHOWN_HINT}\n`, stderr: "" });
    expect(buffer).toEqual([{ v: 1, type: "thing", ref: "alpha", summary: "Thing alpha" }]);
  });

  test("stores the type's canonical ref", async () => {
    const off = registerPresentType("job", {
      description: "A job.",
      refHint: "<id>",
      summarize: (ref) => `Job ${ref}`,
      canonicalRef: (ref) => `queue/${ref}`,
    });
    try {
      const buffer: PresentEntry[] = [];
      const result = await buildPresentCommand(buffer)(["job", "42"], ctx);
      expect(result.stdout).toBe(`Card shown: Job 42\n${CARD_SHOWN_HINT}\n`);
      expect(buffer).toEqual([{ v: 1, type: "job", ref: "queue/42", summary: "Job 42" }]);
    } finally {
      off();
    }
  });

  test("names the program and every type in the chat prompt section", () => {
    const section = presentPromptSection();
    expect(section).toContain("`present <type> <ref>`");
    expect(section).toContain("`present file <path>`");
    expect(section).toContain("Types: thing <name>, plan ");
  });

  test("leaves the chat prompt section empty without types", () => {
    for (const off of unregister) off();
    unregister = [];
    expect(presentPromptSection()).toBe("");
  });

  test("lists the registered types in the help", async () => {
    const result = await buildPresentCommand([])(["--help"], ctx);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(presentHelp());
    expect(result.stdout).toContain("thing <name>");
    expect(result.stdout).toContain("A proposed plan.");
  });

  test("accepts --data that matches the type's schema", async () => {
    const buffer: PresentEntry[] = [];
    const result = await buildPresentCommand(buffer)(["plan", "nightly", "--data", '{"cron":"0 3 * * *"}'], ctx);
    expect(result.exitCode).toBe(0);
    expect(buffer[0]).toEqual({
      v: 1,
      type: "plan",
      ref: "nightly",
      data: { cron: "0 3 * * *" },
      summary: "Plan nightly at 0 3 * * *",
    });
  });

  test("refuses bad calls with a message and records nothing", async () => {
    const buffer: PresentEntry[] = [];
    const run = (...args: string[]) => buildPresentCommand(buffer)(args, ctx);
    const cases: [string[], string][] = [
      [["thing"], "Usage"],
      [["thing", "a", "b"], "Usage"],
      [["nope", "a"], 'unknown type "nope"'],
      [["thing", "missing"], 'thing "missing" does not exist'],
      [["thing", "a", "--data", "{}"], "takes no --data"],
      [["plan", "a", "--data", "{"], "not valid JSON"],
      [["plan", "a", "--data", "[1]"], "must be a JSON object"],
      [["plan", "a", "--data", '{"cron":1}'], "invalid --data at /cron"],
      [["plan", "a", "--data", JSON.stringify({ cron: "x".repeat(9000) })], "larger than"],
      [["plan", "a", "--data"], "needs a value"],
      [["thing", "a", "--verbose"], "unknown option"],
      [["thing", "x".repeat(600)], "longer than"],
    ];
    for (const [args, message] of cases) {
      const result = await run(...args);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(message);
    }
    expect(buffer).toEqual([]);
  });

  test("the exec tool returns the cards of its command and only those", async () => {
    const workDir = await mkdtemp(path.join(tmpdir(), "present-"));
    try {
      const sh = await createShell({ skills: [], resolveSkill: () => undefined, workDir });
      const exec = createSandboxTools(sh).find((tool) => tool.name === "exec")!;

      const first = await exec.execute("call-1", { command: "present thing a && present thing b" });
      expect(first.details.present).toEqual([
        { v: 1, type: "thing", ref: "a", summary: "Thing a" },
        { v: 1, type: "thing", ref: "b", summary: "Thing b" },
      ]);
      expect(first.content).toEqual([
        { type: "text", text: `Card shown: Thing a\n${CARD_SHOWN_HINT}\nCard shown: Thing b\n${CARD_SHOWN_HINT}\n` },
      ]);

      const second = await exec.execute("call-2", { command: "echo hi" });
      expect(second.details.present).toBeUndefined();

      // A card shown before the command failed is still returned.
      const failed = await exec.execute("call-3", { command: "present thing c; present thing missing" });
      expect(failed.details.exitCode).toBe(1);
      expect(failed.details.present).toEqual([{ v: 1, type: "thing", ref: "c", summary: "Thing c" }]);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  });
});
