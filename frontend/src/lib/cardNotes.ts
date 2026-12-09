/**
 * Card notes: after the user acts on a chat card (activates a workflow,
 * creates a connection, ...), the card records `{ type, ref, action }` for
 * the conversation. Pending notes are kept with the conversation in
 * IndexedDB and sent with its next `POST /api/chat`, where the server tells
 * the agent from fixed per-type templates (see ARCHITECTURE.md, "Chat
 * cards"). A note never carries form values.
 *
 * The chat view provides where notes go (`setCardNoteSink`); a card asks for
 * its recorder with `cardNoter(entry)` while it initializes. Cards rendered
 * outside a chat get a recorder that does nothing.
 */

import { getContext, setContext } from "svelte";
import { CARD_NOTE_ACTION_PATTERN, CARD_NOTES_MAX, type CardNote, type PresentEntry } from "$shared/present";

const CARD_NOTE_CONTEXT = Symbol("card-notes");

/** Receives the notes of the cards below it. */
export type CardNoteSink = (note: CardNote) => void;

/** Records an action on one card, e.g. `note("activate")`. */
export type CardNoter = (action: string) => void;

/**
 * Makes the cards below the calling component send their notes to `sink`.
 * Call during component initialization.
 *
 * @param sink - Where notes go (the chat store, for the open conversation)
 */
export function setCardNoteSink(sink: CardNoteSink): void {
  setContext(CARD_NOTE_CONTEXT, sink);
}

/**
 * Returns the note recorder for a card. Call during component initialization.
 *
 * @param entry - Reads the card's entry (a getter, so a changed ref is used)
 * @returns A function recording an action on the card
 */
export function cardNoter(entry: () => PresentEntry): CardNoter {
  const sink = getContext<CardNoteSink | undefined>(CARD_NOTE_CONTEXT);
  return (action) => {
    const { type, ref } = entry();
    sink?.({ type, ref, action });
  };
}

/**
 * Appends a note to the pending ones, keeping the newest {@link CARD_NOTES_MAX}
 * (the server accepts no more per message). A note with an invalid action
 * name (e.g. from an extension card) is dropped, since the server would
 * reject the whole message.
 *
 * @param pending - The pending notes, oldest first
 * @param note - The new note
 * @returns The new list
 */
export function appendCardNote(pending: readonly CardNote[], note: CardNote): CardNote[] {
  if (!CARD_NOTE_ACTION_PATTERN.test(note.action)) return [...pending];
  return [...pending, { type: note.type, ref: note.ref, action: note.action }].slice(-CARD_NOTES_MAX);
}

/**
 * Removes sent notes from the pending ones: each sent note removes one equal
 * pending note, so notes recorded while the request was in flight stay.
 *
 * @param pending - The pending notes now
 * @param sent - The notes that went with the request
 * @returns The notes still to send
 */
export function withoutSentNotes(pending: readonly CardNote[], sent: readonly CardNote[]): CardNote[] {
  const rest = [...pending];
  for (const s of sent) {
    const i = rest.findIndex((n) => n.type === s.type && n.ref === s.ref && n.action === s.action);
    if (i >= 0) rest.splice(i, 1);
  }
  return rest;
}
