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
 * @param node - The element to move
 * @returns The cleanup, which removes the element
 */
export function portal(node: HTMLElement): () => void {
  document.body.appendChild(node);
  return () => node.remove();
}
