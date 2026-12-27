/**
 * Moves an element to `document.body`.
 *
 * @module
 */

/**
 * Svelte attachment for popups at viewport coordinates (`position: fixed`).
 * Rendered in place, a transformed ancestor (e.g. the floating step panel
 * inside the graph viewport) would become their containing block and misplace
 * or clip them.
 *
 * Moving an element takes the focus from what is inside it. Content that
 * focused itself on mount (e.g. a search field) gets the focus back.
 *
 * @param node - The element to move
 * @returns The cleanup, which removes the element
 */
export function portal(node: HTMLElement): () => void {
  const focused = document.activeElement;
  document.body.appendChild(node);
  if (focused && node.contains(focused)) (focused as HTMLElement).focus({ preventScroll: true });
  return () => node.remove();
}
