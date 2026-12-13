import { describe, expect, test } from "bun:test";
import { codeFence, parseCsvPreview, prettyJson, truncateText } from "./fileCard";

describe("parseCsvPreview", () => {
  test("parses quoted fields, doubled quotes and line breaks in quotes", () => {
    const text = 'name,note\r\n"Smith, J.","said ""hi"""\n"multi\nline",x\n';
    expect(parseCsvPreview(text, ",", 10)).toEqual({
      header: ["name", "note"],
      rows: [
        ["Smith, J.", 'said "hi"'],
        ["multi\nline", "x"],
      ],
      totalRows: 2,
    });
  });

  test("keeps maxRows rows but counts all, skips blank lines and the BOM", () => {
    const text = "﻿a\n1\n\n2\n3\n4";
    expect(parseCsvPreview(text, ",", 2)).toEqual({ header: ["a"], rows: [["1"], ["2"]], totalRows: 4 });
  });

  test("pads ragged rows and reads tabs", () => {
    expect(parseCsvPreview("a\tb\n1\n1\t2\t3", "\t", 10)).toEqual({
      header: ["a", "b", ""],
      rows: [
        ["1", "", ""],
        ["1", "2", "3"],
      ],
      totalRows: 2,
    });
  });

  test("is total on empty input", () => {
    expect(parseCsvPreview("", ",", 10)).toEqual({ header: [], rows: [], totalRows: 0 });
  });
});

describe("codeFence", () => {
  test("uses a fence longer than any backtick run in the text", () => {
    expect(codeFence("a", "json")).toBe("```json\na\n```");
    expect(codeFence("x ```` y", "")).toBe("`````\nx ```` y\n`````");
  });
});

describe("prettyJson", () => {
  test("indents valid JSON and keeps the rest", () => {
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson("{oops")).toBe("{oops");
  });
});

describe("truncateText", () => {
  test("cuts long text", () => {
    expect(truncateText("abcdef", 3)).toEqual({ text: "abc", cut: true });
    expect(truncateText("abc", 3)).toEqual({ text: "abc", cut: false });
  });
});
