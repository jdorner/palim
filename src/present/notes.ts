/**
 * Card notes: how the chat agent hears about what the user did on a card
 * (see ARCHITECTURE.md, "Chat cards").
 *
 * The client sends pending notes `{ type, ref, action }` with the next chat
 * message. The server renders them from the card type's fixed templates
 * ({@link renderCardNotes}) and stores the text as a `uiNote` session message
 * before the user message. {@link convertToLlm} folds it into that user
 * message for the model. A note never carries form values, so nothing the
 * user typed into a card reaches the model this way.
 *
 * @module
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, TextContent } from "@earendil-works/pi-ai";
import { type CardNote, PRESENT_REF_MAX_LENGTH } from "../../shared/present";
import { getPresentType } from "./registry";

/** Session message role of rendered card notes. */
export const UI_NOTE_ROLE = "uiNote";

/** Rendered card notes, stored in the session before the user message they came with. */
export interface UiNoteMessage {
  role: typeof UI_NOTE_ROLE;
  /** One sentence per note, separated by newlines. */
  content: string;
  timestamp: number;
}

declare module "@earendil-works/pi-agent-core" {
  interface CustomAgentMessages {
    uiNote: UiNoteMessage;
  }
}

/** Heading the model sees above the notes. */
const NOTES_HEADING = "[Since your last reply, the user acted on cards in the chat]";

/**
 * Makes a ref safe to put into a sentence: one line, capped.
 *
 * @param ref - The ref the client sent
 * @returns The ref without control characters
 */
function cleanRef(ref: string): string {
  return ref
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .trim()
    .slice(0, PRESENT_REF_MAX_LENGTH);
}

/**
 * Renders card notes from their types' templates. Total: a note whose type
 * is not registered (any more) or has no template for its action is dropped.
 *
 * @param notes - The notes the client sent, oldest first
 * @returns One sentence per note, or `[]` when none could be rendered
 */
export function renderCardNotes(notes: readonly CardNote[]): string[] {
  const lines: string[] = [];
  for (const note of notes) {
    const templates = getPresentType(note.type)?.notes;
    if (!templates || !Object.hasOwn(templates, note.action)) continue;
    const ref = cleanRef(note.ref);
    if (!ref) continue;
    lines.push(templates[note.action]!.replaceAll("{ref}", ref));
  }
  return lines;
}

/**
 * Builds the session message for rendered notes.
 *
 * @param lines - The sentences from {@link renderCardNotes}
 * @returns The message, or `undefined` when there is nothing to tell
 */
export function uiNoteMessage(lines: readonly string[]): UiNoteMessage | undefined {
  if (lines.length === 0) return undefined;
  return { role: UI_NOTE_ROLE, content: lines.join("\n"), timestamp: Date.now() };
}

/**
 * Turns notes into the text block put in front of a user message.
 *
 * @param notes - The pending note texts
 * @returns The text block
 */
function notesBlock(notes: readonly string[]): TextContent {
  const items = notes.flatMap((n) => n.split("\n")).map((line) => `- ${line}`);
  return { type: "text", text: `${NOTES_HEADING}\n${items.join("\n")}` };
}

/**
 * Prepends notes to a user message's content.
 *
 * @param message - The user message
 * @param notes - The pending note texts
 * @returns A new user message
 */
function withNotes(message: Extract<Message, { role: "user" }>, notes: readonly string[]): Message {
  const block = notesBlock(notes);
  const content =
    typeof message.content === "string" ? `${block.text}\n\n${message.content}` : [block, ...message.content];
  return { ...message, content };
}

/**
 * Prepares the answer of a cancelled run for the LLM. pi-ai leaves out
 * messages with `stopReason: "aborted"`, but the user read this one and may
 * refer to it, so its text goes to the model as an ordinary answer. Cut-off
 * thinking is dropped: some APIs reject it.
 *
 * @param message - The aborted assistant message
 * @returns The message to send, or `undefined` when it has no text
 */
function cancelledAnswer(message: AssistantMessage): AssistantMessage | undefined {
  const content = message.content.filter((block) => block.type === "text" && block.text.trim());
  return content.length > 0 ? { ...message, content, stopReason: "stop" } : undefined;
}

/**
 * Converts session messages for the LLM: system, user, assistant and tool result
 * messages pass through (the system message carries the prompt and the tool
 * declarations: without it the model gets neither), `uiNote` messages are folded into the next user
 * message (some chat templates reject two user messages in a row), a cancelled
 * answer is reduced to its text ({@link cancelledAnswer}), and everything else (e.g. old `push` rows) is dropped. Notes with no user
 * message after them go into the last user message when it ends the
 * conversation, else into a user message of their own. Total, as
 * pi-agent-core requires.
 *
 * @param messages - The session messages
 * @returns The messages for the LLM
 */
export function convertToLlm(messages: AgentMessage[]): Message[] {
  const out: Message[] = [];
  let pending: string[] = [];
  for (const message of messages) {
    if (message.role === UI_NOTE_ROLE) {
      if (typeof message.content === "string" && message.content) pending.push(message.content);
    } else if (message.role === "user") {
      out.push(pending.length > 0 ? withNotes(message, pending) : message);
      pending = [];
    } else if (message.role === "assistant" && message.stopReason === "aborted") {
      const answer = cancelledAnswer(message);
      if (answer) out.push(answer);
    } else if (message.role === "system" || message.role === "assistant" || message.role === "toolResult") {
      out.push(message);
    }
  }
  if (pending.length > 0) {
    const last = out.at(-1);
    if (last?.role === "user") out[out.length - 1] = withNotes(last, pending);
    else out.push({ role: "user", content: notesBlock(pending).text, timestamp: Date.now() });
  }
  return out;
}
