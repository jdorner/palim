/**
 * Header colors ("tones") for `Dialog` and `AlertDialog`.
 *
 * A dialog's header band takes the color of what it belongs to: the page's
 * section (the same color class as its sidebar and page header icon) or an
 * explicit tone such as a job's automation type. Tones are given as the Tailwind
 * text color classes used elsewhere (`"text-violet-500 dark:text-violet-300"`)
 * and resolved to a palette CSS variable. The band is a light tint of the tone
 * over the page background, so it stays calm and readable in both themes.
 *
 * @module
 */

/** CSS custom property the app shell sets to the current page's tone; dialogs inherit it. */
export const DIALOG_TONE_VAR = "--dialog-tone";

/** Band color when neither the dialog nor the page has a tone. */
export const DEFAULT_DIALOG_TONE = "var(--color-slate-500)";

/** Band color for destructive confirmations. */
export const DESTRUCTIVE_DIALOG_TONE = "var(--color-red-600)";

/** Lightest shade used for a tone, so the tint and icon stay visible. */
const MIN_BAND_SHADE = 600;

/** First light-mode palette text class, e.g. `text-violet-500` (a `dark:` variant is skipped). */
const TEXT_COLOR_CLASS = /(?:^|\s)text-([a-z]+)-(\d{2,3})(?=\s|$)/;

/**
 * Resolves a Tailwind text color class to the CSS color of a dialog's tone.
 * Uses the class's palette color at shade 600 or darker, in both themes.
 * @param textClass - Tailwind classes such as `"text-violet-500 dark:text-violet-300"`
 * @returns A CSS color (`var(--color-violet-600)`), or `undefined` when the classes hold no palette text color
 */
export function dialogToneColor(textClass: string | undefined | null): string | undefined {
  if (!textClass) return undefined;
  const match = TEXT_COLOR_CLASS.exec(textClass);
  if (!match) return undefined;
  const [, name, shade] = match;
  return `var(--color-${name}-${Math.max(MIN_BAND_SHADE, Number(shade))})`;
}

/** Share of the tone in the band's background tint. */
const BAND_TINT_PERCENT = 14;

/** Share of the tone in the separator line below the band: the same hue, more color. */
const BAND_SEPARATOR_PERCENT = 40;

/**
 * Background of a dialog header band: a light tint of the tone over the theme background.
 * @param color - CSS color of the tone (from {@link dialogToneColor} or a `var(...)` fallback chain)
 * @returns A CSS `color-mix()` expression
 */
export function dialogBandBackground(color: string): string {
  return `color-mix(in oklab, ${color} ${BAND_TINT_PERCENT}%, var(--color-background))`;
}

/**
 * Color of the separator line between a dialog's header band and its content:
 * the band's tone with a higher share than the band's tint.
 * @param color - CSS color of the tone (from {@link dialogToneColor} or a `var(...)` fallback chain)
 * @returns A CSS `color-mix()` expression
 */
export function dialogBandSeparator(color: string): string {
  return `color-mix(in oklab, ${color} ${BAND_SEPARATOR_PERCENT}%, var(--color-background))`;
}
