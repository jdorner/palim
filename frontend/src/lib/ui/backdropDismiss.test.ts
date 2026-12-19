import { describe, expect, test } from "bun:test";
import { backdropDismiss } from "./backdropDismiss";

/** A backdrop stand-in that delivers events with a chosen target, as bubbling from a child would. */
function setup() {
  const listeners = new Map<string, (e: Event) => void>();
  const backdrop = {
    addEventListener: (type: string, fn: (e: Event) => void) => listeners.set(type, fn),
    removeEventListener: (type: string) => listeners.delete(type),
  } as unknown as HTMLElement;
  const panel = {} as HTMLElement;
  const send = (type: string, target: HTMLElement) => listeners.get(type)?.({ target } as unknown as Event);
  let dismissed = 0;
  const action = backdropDismiss(backdrop, () => dismissed++);
  /** Presses on one element and releases on another; the click goes to their common ancestor. */
  const clickFromTo = (down: HTMLElement, up: HTMLElement) => {
    send("pointerdown", down);
    send("pointerup", up);
    send("click", down === up ? down : backdrop);
  };
  return { backdrop, panel, action, listeners, clickFromTo, dismissed: () => dismissed };
}

describe("backdropDismiss", () => {
  test("dismisses on a click on the backdrop", () => {
    const s = setup();
    s.clickFromTo(s.backdrop, s.backdrop);
    expect(s.dismissed()).toBe(1);
  });

  test("ignores clicks inside the panel", () => {
    const s = setup();
    s.clickFromTo(s.panel, s.panel);
    expect(s.dismissed()).toBe(0);
  });

  test("ignores a press inside the panel that is released on the backdrop, and the reverse", () => {
    const s = setup();
    s.clickFromTo(s.panel, s.backdrop);
    s.clickFromTo(s.backdrop, s.panel);
    expect(s.dismissed()).toBe(0);
    s.clickFromTo(s.backdrop, s.backdrop);
    expect(s.dismissed()).toBe(1);
  });

  test("uses the updated callback and removes its listeners", () => {
    const s = setup();
    let updated = 0;
    s.action.update(() => updated++);
    s.clickFromTo(s.backdrop, s.backdrop);
    expect([s.dismissed(), updated]).toEqual([0, 1]);
    s.action.destroy();
    expect(s.listeners.size).toBe(0);
  });
});
