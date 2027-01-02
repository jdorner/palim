/**
 * Key format of global secrets and variables, shared by the API and the forms.
 *
 * @module
 */

/** Longest key of a global secret or variable. */
export const GLOBAL_KEY_MAX_LENGTH = 64;

/** Valid key: UPPER_SNAKE_CASE, 1 to 64 characters, starting with a letter. */
export const GLOBAL_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * Turns typed or pasted text into a valid key: letters become upper case,
 * spaces and hyphens become `_`, and every other character that is not allowed
 * is dropped, as is anything before the first letter.
 *
 * @param text - The raw text of the key field
 * @returns A key matching {@link GLOBAL_KEY_PATTERN}, or an empty string
 */
export function formatGlobalKey(text: string): string {
  return text
    .toUpperCase()
    .replace(/[\s-]/g, "_")
    .replace(/[^A-Z0-9_]/g, "")
    .replace(/^[^A-Z]+/, "")
    .slice(0, GLOBAL_KEY_MAX_LENGTH);
}
