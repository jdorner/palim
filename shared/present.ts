/**
 * Chat card entries: what the sandbox program `present` records for the chat
 * UI to render as a card (see ARCHITECTURE.md, "Chat cards").
 *
 * An entry names an object by reference; the card loads the object live with
 * the viewer's permissions. Entries travel in the `exec` tool result's
 * `details.present`, are stored with the `toolResult` session message, and
 * never reach the LLM.
 *
 * @module
 */

/** Version of the entry format. */
export const PRESENT_ENTRY_VERSION = 1;

/** Largest `data` payload of an entry, in bytes of its JSON encoding. */
export const PRESENT_DATA_MAX_BYTES = 8192;

/** Longest `ref` of an entry. */
export const PRESENT_REF_MAX_LENGTH = 512;

/** Longest `summary` of an entry. */
export const PRESENT_SUMMARY_MAX_LENGTH = 500;

/**
 * Valid card type names: lowercase letters, digits and dashes, optionally
 * prefixed with an extension name and a colon (`datatables:table`).
 */
export const PRESENT_TYPE_PATTERN = /^[a-z][a-z0-9-]{0,62}(?::[a-z][a-z0-9-]{0,62})?$/;

/** One card shown in the chat. */
export interface PresentEntry {
  /** Entry format version ({@link PRESENT_ENTRY_VERSION}). */
  v: 1;
  /** Card type, e.g. `workflow` or `run`. */
  type: string;
  /** The object the card shows (workflow name, run ID, work-dir path, ...). */
  ref: string;
  /** A proposal for an object that does not exist yet, or a view of one that does; never a secret value. */
  data?: Record<string, unknown>;
  /** One line describing the object, shown when the card cannot load it. */
  summary: string;
}

/**
 * Checks whether a value is a well-formed {@link PresentEntry}.
 *
 * @param value - Any value
 * @returns Whether it is an entry
 */
export function isPresentEntry(value: unknown): value is PresentEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as Record<string, unknown>;
  return (
    e.v === PRESENT_ENTRY_VERSION &&
    typeof e.type === "string" &&
    PRESENT_TYPE_PATTERN.test(e.type) &&
    typeof e.ref === "string" &&
    e.ref.length > 0 &&
    e.ref.length <= PRESENT_REF_MAX_LENGTH &&
    typeof e.summary === "string" &&
    (e.data === undefined || (typeof e.data === "object" && e.data !== null && !Array.isArray(e.data)))
  );
}

/**
 * Reads the card entries of a tool result's `details`. Total: anything that
 * is not an object with a `present` array yields `[]`, and malformed entries
 * are dropped.
 *
 * @param details - A tool result's `details`
 * @returns The well-formed entries, in order
 */
export function readPresentEntries(details: unknown): PresentEntry[] {
  if (!details || typeof details !== "object") return [];
  const list = (details as { present?: unknown }).present;
  return Array.isArray(list) ? list.filter(isPresentEntry) : [];
}

/** Valid card action names: lowercase letters, digits and dashes (`activate`, `sign-in`). */
export const CARD_NOTE_ACTION_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

/** Most card notes one chat request may carry; older ones beyond it are dropped. */
export const CARD_NOTES_MAX = 20;

/**
 * What the user did on a card: the client records one per action and sends the
 * pending ones with the next chat message, so the agent hears about it (see
 * ARCHITECTURE.md, "Chat cards"). Never carries form values.
 */
export interface CardNote {
  /** The card's type, e.g. `workflow`. */
  type: string;
  /** The card's ref, as stored in its entry. */
  ref: string;
  /** What the user did, e.g. `activate`; the type's note templates name the valid ones. */
  action: string;
}
