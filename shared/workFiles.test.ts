import { describe, expect, test } from "bun:test";
import { formatByteSize, normalizeWorkPath, workFileKind, workFileMimeType } from "./workFiles";

describe("normalizeWorkPath", () => {
  test("normalizes slashes and dot segments", () => {
    expect(normalizeWorkPath("reports/q3.csv")).toBe("reports/q3.csv");
    expect(normalizeWorkPath("/reports//./q3.csv")).toBe("reports/q3.csv");
    expect(normalizeWorkPath("reports\\q3.csv")).toBe("reports/q3.csv");
  });

  test("refuses paths that climb out, are empty or odd", () => {
    for (const bad of ["", ".", "/", "../x", "a/../../x", "a/..", "C:/x", "a\0b", "x".repeat(513)]) {
      expect(normalizeWorkPath(bad)).toBeNull();
    }
  });
});

describe("workFileKind", () => {
  test("decides by extension, case-insensitively", () => {
    expect(workFileKind("a/chart.PNG")).toBe("image");
    expect(workFileKind("logo.svg")).toBe("image");
    expect(workFileKind("README.md")).toBe("markdown");
    expect(workFileKind("data.tsv")).toBe("csv");
    expect(workFileKind("data.json")).toBe("json");
    expect(workFileKind("notes.txt")).toBe("text");
    expect(workFileKind("scan.pdf")).toBe("other");
    expect(workFileKind("Makefile")).toBe("other");
    expect(workFileKind(".env")).toBe("other");
  });
});

describe("workFileMimeType", () => {
  test("serves text as text/plain, never as HTML", () => {
    expect(workFileMimeType("page.html")).toBe("text/plain; charset=utf-8");
    expect(workFileMimeType("data.json")).toBe("text/plain; charset=utf-8");
    expect(workFileMimeType("logo.svg")).toBe("image/svg+xml");
    expect(workFileMimeType("photo.jpg")).toBe("image/jpeg");
    expect(workFileMimeType("scan.pdf")).toBe("application/octet-stream");
  });
});

describe("formatByteSize", () => {
  test("picks a unit", () => {
    expect(formatByteSize(0)).toBe("0 B");
    expect(formatByteSize(1023)).toBe("1023 B");
    expect(formatByteSize(1536)).toBe("1.5 KB");
    expect(formatByteSize(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatByteSize(-1)).toBe("");
    expect(formatByteSize(2048, (n) => n.toFixed(1).replace(".", ","))).toBe("2,0 KB");
  });
});
