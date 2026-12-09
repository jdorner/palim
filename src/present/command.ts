/**
 * The sandbox program `present`: shows a chat card for a Palim object.
 *
 * ```
 * present <type> <ref> [--data '<json>']
 * present --help
 * ```
 *
 * The program checks the call against the type's registry entry, prints the
 * summary (all the agent sees), and records the card entry in the shell's
 * buffer. The `exec` tool drains the buffer into its result's
 * `details.present` (see `src/tools/file.ts`).
 *
 * @module
 */

import { Value } from "@sinclair/typebox/value";
import type { CommandContext, ExecResult } from "just-bash";
import {
  PRESENT_DATA_MAX_BYTES,
  PRESENT_ENTRY_VERSION,
  PRESENT_REF_MAX_LENGTH,
  PRESENT_SUMMARY_MAX_LENGTH,
  type PresentEntry,
} from "../../shared/present";
import { SANDBOX_WORK_DIR } from "../tools/sandboxPaths";
import { getPresentType, listPresentTypes, type PresentCallContext } from "./registry";

const USAGE = "Usage: present <type> <ref> [--data '<json>']";

/**
 * Printed after each card. The agent sees only the summary, so it would
 * otherwise repeat what the card already shows (all rows of a table, every
 * step of a workflow) in its answer. It also says that showing the card is
 * done: small local models took the bare output for a new user message and
 * carried out an earlier request again.
 */
export const CARD_SHOWN_HINT =
  "The card is in the chat now and needs nothing more from you; do not repeat its content (rows, fields, steps). " +
  "Go on with the user's latest message only, adding just what the card does not show.";

/**
 * Builds the help text: usage plus the registered types.
 *
 * @returns The help text, ending with a newline
 */
export function presentHelp(): string {
  const lines = [
    USAGE,
    "",
    "Shows the user an interactive card for a Palim object in the chat.",
    "The card loads the object live, so show objects after creating or changing them.",
    "You only get the card's one-line summary back. Do not repeat what the card shows in your answer.",
    "",
  ];
  const list = listPresentTypes();
  if (list.length === 0) {
    lines.push("No card types are available.");
  } else {
    lines.push("Types:");
    const width = Math.max(...list.map(([name, def]) => `${name} ${def.refHint}`.length));
    for (const [name, def] of list) {
      lines.push(`  ${`${name} ${def.refHint}`.padEnd(width)}  ${def.description}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Builds the chat system prompt's section on cards. The program is no skill,
 * so without it the agent does not know cards exist (it pastes files into
 * its answer or says it cannot offer a download). Lists only type names and
 * refs; `present --help` has the details.
 *
 * @returns The section, or `""` when no card type is registered
 */
export function presentPromptSection(): string {
  const list = listPresentTypes();
  if (list.length === 0) return "";
  return [
    "Chat cards: the built-in program `present <type> <ref>` shows the user an interactive card in this chat " +
      "(run `present --help` for what each type shows and offers). Prefer a card to pasting content:",
    "- a work-dir file to show or download (image, PDF, Markdown, CSV, JSON, ...): `present file <path>`",
    "- a Palim object you created, changed or started: its card; a missing connection, secret or variable: its card, where the user enters the value",
    `Types: ${list.map(([name, def]) => `${name} ${def.refHint}`).join(", ")}`,
  ].join("\n");
}

/**
 * Fails the command with a message on stderr.
 *
 * @param message - What went wrong
 * @returns The failed result
 */
function fail(message: string): ExecResult {
  return { exitCode: 1, stdout: "", stderr: `present: ${message}\n` };
}

/**
 * Parses and checks the `--data` argument.
 *
 * @param raw - The JSON text
 * @returns The parsed object, or an error message
 */
function parseData(raw: string): { data: Record<string, unknown> } | { error: string } {
  if (new TextEncoder().encode(raw).length > PRESENT_DATA_MAX_BYTES) {
    return { error: `--data is larger than ${PRESENT_DATA_MAX_BYTES} bytes` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: "--data is not valid JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "--data must be a JSON object" };
  }
  return { data: parsed as Record<string, unknown> };
}

/**
 * Builds the `present` program handler for one shell.
 *
 * @param buffer - The shell's card buffer; every successful call appends one entry
 * @returns A command handler suitable for `defineCommand()`
 */
export function buildPresentCommand(
  buffer: PresentEntry[],
): (args: string[], ctx: CommandContext) => Promise<ExecResult> {
  return async (args, ctx) => {
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
      return { exitCode: 0, stdout: presentHelp(), stderr: "" };
    }

    const positional: string[] = [];
    let rawData: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--data") {
        if (i + 1 >= args.length) return fail("--data needs a value");
        rawData = args[++i];
      } else if (arg.startsWith("--data=")) {
        rawData = arg.slice("--data=".length);
      } else if (arg.startsWith("-")) {
        return fail(`unknown option ${arg}\n${USAGE}`);
      } else {
        positional.push(arg);
      }
    }

    const [type, ref, ...rest] = positional;
    if (!type || !ref || rest.length > 0) return fail(USAGE);

    const definition = getPresentType(type);
    if (!definition) {
      const known = listPresentTypes().map(([name]) => name);
      return fail(`unknown type "${type}". Types: ${known.length > 0 ? known.join(", ") : "none"}`);
    }
    if (ref.length > PRESENT_REF_MAX_LENGTH) return fail(`ref is longer than ${PRESENT_REF_MAX_LENGTH} characters`);

    let data: Record<string, unknown> | undefined;
    if (rawData !== undefined) {
      if (!definition.dataSchema) return fail(`type "${type}" takes no --data`);
      const parsed = parseData(rawData);
      if ("error" in parsed) return fail(parsed.error);
      if (!Value.Check(definition.dataSchema, parsed.data)) {
        const first = Value.Errors(definition.dataSchema, parsed.data).First();
        return fail(`invalid --data${first ? ` at ${first.path || "/"}: ${first.message}` : ""}`);
      }
      data = parsed.data;
    }

    const context: PresentCallContext = { cwd: ctx?.cwd || SANDBOX_WORK_DIR };
    const problem = await definition.validate?.(ref, data, context);
    if (problem) return fail(problem);

    const summary = (await definition.summarize(ref, data, context)).slice(0, PRESENT_SUMMARY_MAX_LENGTH);
    const storedRef = definition.canonicalRef ? await definition.canonicalRef(ref, context) : ref;
    buffer.push({ v: PRESENT_ENTRY_VERSION, type, ref: storedRef, ...(data ? { data } : {}), summary });
    return { exitCode: 0, stdout: `Card shown: ${summary}\n${CARD_SHOWN_HINT}\n`, stderr: "" };
  };
}
