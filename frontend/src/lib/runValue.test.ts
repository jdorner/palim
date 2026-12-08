import { describe, expect, test } from "bun:test";
import { describeRunValue, fencedCode, truncateText } from "./runValue";

describe("describeRunValue", () => {
  test("treats null and undefined as empty", () => {
    expect(describeRunValue(null)).toEqual({ kind: "empty", text: "", bytes: 0 });
    expect(describeRunValue(undefined)).toEqual({ kind: "empty", text: "", bytes: 0 });
  });

  test("keeps a string as text and counts UTF-8 bytes", () => {
    expect(describeRunValue("Grüße")).toEqual({ kind: "text", text: "Grüße", bytes: 7 });
  });

  test("pretty-prints an object and counts its fields", () => {
    const info = describeRunValue({ a: 1, b: [2] });
    expect(info.kind).toBe("json");
    expect(info.text).toBe('{\n  "a": 1,\n  "b": [\n    2\n  ]\n}');
    expect(info.fields).toBe(2);
    expect(info.items).toBeUndefined();
  });

  test("counts the items of an array", () => {
    const info = describeRunValue([1, 2, 3]);
    expect(info.kind).toBe("json");
    expect(info.items).toBe(3);
    expect(info.fields).toBeUndefined();
  });

  test("shows numbers and booleans as scalars", () => {
    expect(describeRunValue(42)).toEqual({ kind: "scalar", text: "42", bytes: 2 });
    expect(describeRunValue(false)).toEqual({ kind: "scalar", text: "false", bytes: 5 });
  });

  test("does not throw for a value JSON cannot encode", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(describeRunValue(cyclic).kind).toBe("json");
  });
});

describe("truncateText", () => {
  test("keeps short text", () => {
    expect(truncateText("abc", 5)).toEqual({ text: "abc", truncated: false });
  });

  test("cuts long text", () => {
    expect(truncateText("abcdef", 4)).toEqual({ text: "abcd", truncated: true });
  });
});

describe("fencedCode", () => {
  test("uses three backticks by default", () => {
    expect(fencedCode('{"a":1}', "json")).toBe('```json\n{"a":1}\n```');
  });

  test("uses a longer fence than any backtick run inside", () => {
    expect(fencedCode('"```x```"', "json")).toBe('````json\n"```x```"\n````');
  });
});
