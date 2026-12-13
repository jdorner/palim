/**
 * Svelte attachment that marks the list entry a page was linked to (see
 * `triggerRefLinks.ts`) and scrolls it into view.
 *
 * @module
 */

import type { Attachment } from "svelte/attachments";

/** Class of the linked entry (a light background, see `semantic.css`). */
const LINKED_CLASS = "linked-row";

/**
 * Marks an entry as linked and scrolls it to the middle of the view. The mark
 * stays while the page shows the link (it is the page's address). List
 * pages render each entry twice (cards on small screens, a table row on large
 * ones); only the visible one is scrolled to.
 *
 * @param linked - Whether this entry is the one the page was linked to
 * @returns The attachment (does nothing when `linked` is false)
 */
export function revealLinked(linked: boolean): Attachment<HTMLElement> {
  return (node) => {
    if (!linked) return;
    node.classList.add(LINKED_CLASS);
    if (node.getClientRects().length > 0) node.scrollIntoView({ block: "center" });
    return () => node.classList.remove(LINKED_CLASS);
  };
}
