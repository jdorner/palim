/**
 * Dismisses an overlay when its backdrop is clicked.
 *
 * A `click` alone is not enough to tell: when the mouse is pressed inside the
 * panel and released outside of it (e.g. while selecting text), the browser
 * sends the click to the closest common ancestor, which is the backdrop. So the
 * press and the release must both have happened on the backdrop itself.
 *
 * @module
 */

/**
 * Creates the Svelte attachment for the backdrop element, which contains the
 * overlay's panel: `{@attach backdropDismiss(() => onClose?.())}`. Pass an
 * arrow function that reads the callback when it is called: reading it in the
 * tag attaches the listeners anew whenever the callback changes.
 *
 * @param onDismiss - Called when the backdrop itself was pressed and released
 * @returns The attachment, whose cleanup removes the listeners
 */
export function backdropDismiss(onDismiss: () => void) {
  return (backdrop: HTMLElement): (() => void) => {
    let pressed = false;
    let released = false;

    const onPointerDown = (e: Event) => {
      pressed = e.target === backdrop;
      released = false;
    };
    const onPointerUp = (e: Event) => {
      released = e.target === backdrop;
    };
    const onClick = (e: Event) => {
      const onBackdrop = pressed && released && e.target === backdrop;
      pressed = false;
      released = false;
      if (onBackdrop) onDismiss();
    };

    backdrop.addEventListener("pointerdown", onPointerDown);
    backdrop.addEventListener("pointerup", onPointerUp);
    backdrop.addEventListener("click", onClick);

    return () => {
      backdrop.removeEventListener("pointerdown", onPointerDown);
      backdrop.removeEventListener("pointerup", onPointerUp);
      backdrop.removeEventListener("click", onClick);
    };
  };
}
