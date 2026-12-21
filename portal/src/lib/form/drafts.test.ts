import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { formFields, normalizeForm } from "../../../../shared/forms";
import { clearDraft, clearDrafts, DRAFT_MAX_AGE_MS, loadDraft, saveDraft } from "./drafts";

/** An in-memory `localStorage`. */
class MemoryStorage implements Storage {
  #items = new Map<string, string>();
  get length() {
    return this.#items.size;
  }
  clear() {
    this.#items.clear();
  }
  getItem(key: string) {
    return this.#items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.#items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.#items.delete(key);
  }
  setItem(key: string, value: string) {
    this.#items.set(key, value);
  }
}

const fields = formFields(
  normalizeForm({
    type: "object",
    properties: {
      note: { type: "string" },
      amount: { type: "number" },
      receipt: { type: "object", format: "file" },
    },
  }),
);
const start = { values: { note: "", amount: "", receipt: [] }, comment: "" };

let store: MemoryStorage;
beforeEach(() => {
  store = new MemoryStorage();
  globalThis.localStorage = store;
});
afterEach(() => {
  // @ts-expect-error The test runtime has no localStorage of its own.
  delete globalThis.localStorage;
});

describe("drafts", () => {
  test("keep the inputs and the comment, without files", () => {
    const input = { values: { note: "half done", amount: 5, receipt: [{ key: "k" }] }, comment: "later" };
    saveDraft("u1", "t1", fields, input, start);
    expect(loadDraft("u1", "t1", fields)).toEqual({ values: { note: "half done", amount: 5 }, comment: "later" });
    expect(loadDraft("u2", "t1", fields)).toBeNull();
  });

  test("inputs equal to the start values are no draft", () => {
    saveDraft("u1", "t1", fields, { ...start, comment: "x" }, start);
    saveDraft("u1", "t1", fields, start, start);
    expect(store.length).toBe(0);
  });

  test("a changed form only takes fields that still fit", () => {
    saveDraft("u1", "t1", fields, { values: { note: "n", amount: 5 }, comment: "" }, start);
    const changed = formFields(normalizeForm({ type: "object", properties: { amount: { type: "string" } } }));
    expect(loadDraft("u1", "t1", changed)).toEqual({ values: {}, comment: "" });
  });

  test("old drafts expire; clearing removes one or all of an account", () => {
    const input = { values: { note: "n" }, comment: "" };
    saveDraft("u1", "old", fields, input, start, 0);
    expect(loadDraft("u1", "old", fields, DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(store.length).toBe(0);

    saveDraft("u1", "t1", fields, input, start);
    saveDraft("u1", "t2", fields, input, start);
    saveDraft("u2", "t1", fields, input, start);
    clearDraft("u1", "t1");
    expect(loadDraft("u1", "t1", fields)).toBeNull();
    clearDrafts("u1");
    expect(store.length).toBe(1);
    expect(loadDraft("u2", "t1", fields)).not.toBeNull();
  });
});
