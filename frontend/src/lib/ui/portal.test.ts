import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { portal } from "./portal";

/** A document stand-in whose `appendChild` drops the focus, as browsers do when a focused element moves. */
const doc = {
  activeElement: null as unknown,
  body: {
    children: [] as unknown[],
    appendChild(node: unknown) {
      doc.body.children.push(node);
      doc.activeElement = doc.body;
    },
  },
};

/** An element stand-in that takes the focus of {@link doc}. */
function focusable() {
  const el = {
    focus: () => {
      doc.activeElement = el;
    },
  };
  return el;
}

/** A popup stand-in that contains the given elements. */
function popup(...inside: unknown[]) {
  const node = {
    contains: (el: unknown) => inside.includes(el),
    remove: () => {
      doc.body.children = doc.body.children.filter((c) => c !== node);
    },
  };
  return node as unknown as HTMLElement;
}

describe("portal", () => {
  const realDocument = globalThis.document;
  beforeEach(() => {
    doc.body.children = [];
    globalThis.document = doc as unknown as Document;
  });
  afterEach(() => {
    globalThis.document = realDocument;
  });

  test("moves the element to the body and removes it on cleanup", () => {
    const node = popup();
    const detach = portal(node);
    expect(doc.body.children).toEqual([node]);
    detach();
    expect(doc.body.children).toEqual([]);
  });

  test("keeps the focus on an element inside", () => {
    const input = focusable();
    doc.activeElement = input;
    portal(popup(input));
    expect(doc.activeElement).toBe(input);
  });

  test("leaves the focus alone when it was outside", () => {
    let focusCalls = 0;
    doc.activeElement = { focus: () => focusCalls++ };
    portal(popup());
    expect(focusCalls).toBe(0);
  });
});
