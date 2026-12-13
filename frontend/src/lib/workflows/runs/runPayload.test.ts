import { describe, expect, test } from "bun:test";
import { fetchRunPayload, loadLastPayload, MAX_REMEMBERED_PAYLOAD_CHARS, saveLastPayload } from "./runPayload";

/** An in-memory Storage; `full` makes setItem throw like an exceeded quota. */
function memoryStorage(full = false): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => {
      data.delete(key);
    },
    setItem: (key, value) => {
      if (full) throw new Error("QuotaExceededError");
      data.set(key, value);
    },
  };
}

describe("last payload", () => {
  test("is remembered per user and workflow as formatted JSON", () => {
    const storage = memoryStorage();
    saveLastPayload(storage, "u1", "wf", { a: 1 });
    expect(loadLastPayload(storage, "u1", "wf")).toBe('{\n  "a": 1\n}');
    expect(loadLastPayload(storage, "u2", "wf")).toBeNull();
    expect(loadLastPayload(storage, "u1", "other")).toBeNull();
  });

  test("needs a signed-in user", () => {
    const storage = memoryStorage();
    saveLastPayload(storage, undefined, "wf", { a: 1 });
    expect(storage.length).toBe(0);
    expect(loadLastPayload(storage, undefined, "wf")).toBeNull();
  });

  test("skips payloads above the size limit", () => {
    const storage = memoryStorage();
    saveLastPayload(storage, "u1", "wf", "x".repeat(MAX_REMEMBERED_PAYLOAD_CHARS));
    expect(loadLastPayload(storage, "u1", "wf")).toBeNull();
  });

  test("a full storage is ignored", () => {
    expect(() => saveLastPayload(memoryStorage(true), "u1", "wf", { a: 1 })).not.toThrow();
  });

  test("keeps primitive and null payloads", () => {
    const storage = memoryStorage();
    saveLastPayload(storage, "u1", "wf", null);
    expect(loadLastPayload(storage, "u1", "wf")).toBe("null");
  });
});

describe("fetchRunPayload", () => {
  const respond =
    (body: unknown, status = 200) =>
    async () =>
      new Response(JSON.stringify(body), { status });

  test("returns the trigger payload", async () => {
    expect(await fetchRunPayload(respond({ triggerPayload: { a: 1 } }), "r1")).toEqual({ ok: true, payload: { a: 1 } });
  });

  test("a run without payload yields null", async () => {
    expect(await fetchRunPayload(respond({}), "r1")).toEqual({ ok: true, payload: null });
  });

  test("hidden results are reported as hidden", async () => {
    expect(await fetchRunPayload(respond({ resultsHidden: true }), "r1")).toEqual({ ok: false, reason: "hidden" });
  });

  test("an HTTP error is reported as failed", async () => {
    expect(await fetchRunPayload(respond({}, 404), "r1")).toEqual({ ok: false, reason: "failed", error: "HTTP 404" });
  });

  test("asks for the run's results", async () => {
    let url = "";
    await fetchRunPayload(async (input) => {
      url = input;
      return new Response("{}");
    }, "a/b");
    expect(url).toBe("/ext/workflows/runs/a%2Fb?include=results");
  });
});
