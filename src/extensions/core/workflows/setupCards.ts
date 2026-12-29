/**
 * Setup cards for missing prerequisites: which analyzer warnings a chat card
 * (`present connection|secret|variable|schedule|webhook`) resolves, and the
 * `present` call that shows it. The `workflow` program prints these calls
 * under its warnings, and the workflow eval checks that the agent made them.
 *
 * The warning texts come from `connectionReferenceCheck.ts`,
 * `dagTemplateValidation.ts` and `triggerRefs.ts`.
 *
 * @module
 */

import { workflowConsumer } from "@shared/consumers";

/** A chat card that sets up one missing object. */
export interface SetupCard {
  /** The card type. */
  type: "connection" | "secret" | "variable" | "schedule" | "webhook";
  /** The object's name, key, ID or slug. */
  ref: string;
  /** True when the object exists but does not allow the workflow yet. */
  accessOnly: boolean;
}

/** Warnings a setup card resolves, in the order they are tried. */
const SETUP_WARNINGS: readonly { pattern: RegExp; type: SetupCard["type"] }[] = [
  { pattern: /^Connection "([^"]+)" does not (exist|allow this workflow)/, type: "connection" },
  { pattern: /^Secret "([^"]+)" (not found|access denied)/, type: "secret" },
  { pattern: /^Variable "([^"]+)" (not found)/, type: "variable" },
  { pattern: /^Schedule "([^"]+)" (does not exist)/, type: "schedule" },
  { pattern: /^Webhook "([^"]+)" (does not exist)/, type: "webhook" },
];

/**
 * Reads which setup card resolves a warning.
 *
 * @param message - An analyzer warning
 * @returns The card, or `null` when no setup card resolves the warning
 */
export function setupCardFor(message: string): SetupCard | null {
  for (const { pattern, type } of SETUP_WARNINGS) {
    const match = pattern.exec(message);
    if (match?.[1]) {
      const accessOnly = match[2] === "allow this workflow" || match[2] === "access denied";
      return { type, ref: match[1], accessOnly };
    }
  }
  return null;
}

/**
 * Quotes a value for the sandbox shell.
 *
 * @param value - The value
 * @returns The value in single quotes
 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * Builds the `present` call that shows a setup card. Placeholders in angle
 * brackets are for the agent to fill in; `present` refuses the call until it
 * has.
 *
 * @param card - The card
 * @param workflowName - The workflow that needs the object
 * @returns The command line
 */
export function setupCardCommand(card: SetupCard, workflowName: string): string {
  const consumers = [workflowConsumer(workflowName)];
  const data = (() => {
    switch (card.type) {
      case "connection":
        return card.accessOnly ? { consumers } : { type: "<type>", consumers };
      case "secret":
        return { consumers };
      case "variable":
        return undefined;
      case "schedule":
        return { name: "<name>", pattern: "<cron>", tz: "<time zone>" };
      case "webhook":
        return { name: "<name>", authType: "hmac-sha256" };
    }
  })();
  const dataArg = data ? ` --data ${shellQuote(JSON.stringify(data))}` : "";
  return `present ${card.type} ${shellQuote(card.ref)}${dataArg}`;
}

/**
 * Formats the setup cards for a workflow's warnings as a block for the
 * `workflow` program's output.
 *
 * @param messages - The warning messages
 * @param workflowName - The workflow
 * @returns The block (starting with a blank line), or `""` when no warning needs a card
 */
export function formatSetupCards(messages: readonly string[], workflowName: string): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const message of messages) {
    const card = setupCardFor(message);
    if (!card || seen.has(`${card.type}:${card.ref}`)) continue;
    seen.add(`${card.type}:${card.ref}`);
    lines.push(`  ${setupCardCommand(card, workflowName)}`);
  }
  if (lines.length === 0) return "";
  return [
    "",
    "",
    "Missing prerequisites: in a chat, show a setup card for each (fill in the <...> parts; the user creates it in the card):",
    ...lines,
  ].join("\n");
}
