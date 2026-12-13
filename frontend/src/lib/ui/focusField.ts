/**
 * Leads the user to a field of the workflow detail panel, e.g. after clicking
 * a warning: scrolls it into view and focuses its input, or briefly marks the
 * field when it has no enabled input (view mode).
 *
 * @module
 */

import { warningFieldCandidates } from "../workflows/workflowDetail";

/** Classes of the briefly marked field. */
const MARK_CLASSES = ["ring-2", "ring-primary", "ring-offset-2", "ring-offset-background", "rounded-sm"];
/** How long the field stays marked. */
const MARK_MS = 1500;
/** Form controls the user can type into or pick from. */
const FOCUSABLE = "input:not([disabled]), textarea:not([disabled]), select:not([disabled])";

/**
 * Shows the panel element of a warning's field. Fields are marked with
 * `data-field`; a nested path falls back to its parent field.
 *
 * @param panel - The detail panel (step or trigger)
 * @param field - The warning's field path (e.g. `headers.Authorization`)
 * @returns True when a field element was found
 */
export function focusField(panel: HTMLElement, field: string): boolean {
  const target = warningFieldCandidates(field)
    .map((candidate) => panel.querySelector<HTMLElement>(`[data-field="${CSS.escape(candidate)}"]`))
    .find((element) => element !== null);
  if (!target) return false;
  target.scrollIntoView({ block: "center" });
  const input = target.querySelector<HTMLElement>(FOCUSABLE);
  if (input) {
    // The input's own focus ring shows the field.
    input.focus({ preventScroll: true });
  } else {
    target.classList.add(...MARK_CLASSES);
    setTimeout(() => target.classList.remove(...MARK_CLASSES), MARK_MS);
  }
  return true;
}
