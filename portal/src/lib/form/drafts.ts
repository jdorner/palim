/**
 * Drafts of task answers, kept in this browser per account and task, so a
 * closed tab or a reload does not lose what was typed. Files are not kept:
 * their uploads expire, and a file input cannot be filled in again.
 *
 * @module
 */

import { type FieldKind, type FormField, isFileField } from "$shared/forms";

/** Prefix of the storage keys of drafts. */
const PREFIX = "palim.draft.";

/** How long a draft is kept without being changed. */
export const DRAFT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** What is stored for a draft. */
interface StoredDraft {
  /** The kind of each saved field, so a changed form only takes what still fits. */
  kinds: Record<string, FieldKind>;
  /** Input values by field key (files left out). */
  values: Record<string, unknown>;
  /** The comment. */
  comment: string;
  /** When the draft was saved (epoch ms). */
  savedAt: number;
}

/** A draft that fits the current form. */
export interface Draft {
  /** Input values of fields that still exist with the same kind. */
  values: Record<string, unknown>;
  /** The comment. */
  comment: string;
}

/** The storage, or null where the browser refuses it (e.g. private mode). */
function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The storage key of a task's draft. */
function draftKey(userId: string, taskId: string): string {
  return `${PREFIX}${userId}.${taskId}`;
}

/** The inputs worth keeping: every field but files. */
function keptValues(fields: FormField[], values: Record<string, unknown>) {
  const kinds: Record<string, FieldKind> = {};
  const kept: Record<string, unknown> = {};
  for (const field of fields) {
    if (isFileField(field) || !Object.hasOwn(values, field.key)) continue;
    kinds[field.key] = field.kind;
    kept[field.key] = values[field.key];
  }
  return { kinds, values: kept };
}

/**
 * Saves the inputs of a task. Inputs equal to the start values are no draft:
 * the stored one is removed.
 *
 * @param userId - The signed-in account
 * @param taskId - The task
 * @param fields - The form fields
 * @param input - The current inputs and comment
 * @param start - The inputs and comment the task was opened with
 * @param now - The current time (epoch ms)
 */
export function saveDraft(
  userId: string,
  taskId: string,
  fields: FormField[],
  input: Draft,
  start: Draft,
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  const current = keptValues(fields, input.values);
  const unchanged =
    input.comment === start.comment &&
    JSON.stringify(current.values) === JSON.stringify(keptValues(fields, start.values).values);
  try {
    if (unchanged) store.removeItem(draftKey(userId, taskId));
    else store.setItem(draftKey(userId, taskId), JSON.stringify({ ...current, comment: input.comment, savedAt: now }));
  } catch {
    // Storage full or refused: the draft is a convenience, the form keeps working.
  }
}

/**
 * Loads the draft of a task: the inputs of fields that still exist with the
 * same kind, and the comment. A draft older than {@link DRAFT_MAX_AGE_MS} is removed.
 *
 * @param userId - The signed-in account
 * @param taskId - The task
 * @param fields - The current form fields
 * @param now - The current time (epoch ms)
 * @returns The draft, or null when there is none
 */
export function loadDraft(userId: string, taskId: string, fields: FormField[], now = Date.now()): Draft | null {
  const store = storage();
  const raw = store?.getItem(draftKey(userId, taskId));
  if (!store || !raw) return null;
  let draft: StoredDraft;
  try {
    draft = JSON.parse(raw) as StoredDraft;
  } catch {
    store.removeItem(draftKey(userId, taskId));
    return null;
  }
  if (typeof draft.savedAt !== "number" || now - draft.savedAt > DRAFT_MAX_AGE_MS) {
    store.removeItem(draftKey(userId, taskId));
    return null;
  }
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (Object.hasOwn(draft.values ?? {}, field.key) && draft.kinds?.[field.key] === field.kind) {
      values[field.key] = draft.values[field.key];
    }
  }
  return { values, comment: typeof draft.comment === "string" ? draft.comment : "" };
}

/**
 * Removes the draft of a task (after it was answered, or once it is closed).
 *
 * @param userId - The signed-in account
 * @param taskId - The task
 */
export function clearDraft(userId: string, taskId: string): void {
  storage()?.removeItem(draftKey(userId, taskId));
}

/**
 * Removes all drafts of an account, e.g. when it signs out.
 *
 * @param userId - The account
 */
export function clearDrafts(userId: string): void {
  const store = storage();
  if (!store) return;
  const prefix = `${PREFIX}${userId}.`;
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  for (const key of keys) store.removeItem(key);
}
