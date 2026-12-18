import { describe, expect, test } from "bun:test";
import { allowsAll, createAllowCheck, matchesPattern, normalizePatterns, patternSuggestions } from "./allowList";

describe("matchesPattern", () => {
  test("global, prefix, and exact patterns", () => {
    expect(matchesPattern("workflow:a", "*")).toBe(true);
    expect(matchesPattern("workflow:a", "workflow:*")).toBe(true);
    expect(matchesPattern("workflow:manual-motd", "workflow:manual-*")).toBe(true);
    expect(matchesPattern("workflow:daily", "workflow:manual-*")).toBe(false);
    expect(matchesPattern("workflow:manual-motd-message", "workflow:manual-motd-message")).toBe(true);
    expect(matchesPattern("workflow:manual-motd-message-2", "workflow:manual-motd-message")).toBe(false);
  });
});

describe("normalizePatterns", () => {
  test("accepts arrays and comma-separated strings, drops blanks", () => {
    expect(normalizePatterns([" workflow:a ", "", "workflow:b"])).toEqual(["workflow:a", "workflow:b"]);
    expect(normalizePatterns("workflow:a, workflow:b,")).toEqual(["workflow:a", "workflow:b"]);
    expect(normalizePatterns(undefined)).toEqual([]);
  });
});

describe("createAllowCheck", () => {
  test("an empty list allows every workflow", () => {
    expect(createAllowCheck([])("anything")).toBe(true);
  });

  test("patterns restrict by workflow name", () => {
    const allowed = createAllowCheck(["workflow:manual-motd-message", "workflow:report-*"]);
    expect(allowed("manual-motd-message")).toBe(true);
    expect(allowed("report-daily")).toBe(true);
    expect(allowed("cleanup")).toBe(false);
  });

  test("a pattern without the workflow: prefix matches nothing but *", () => {
    expect(createAllowCheck(["cleanup"])("cleanup")).toBe(false);
    expect(createAllowCheck(["*"])("cleanup")).toBe(true);
  });
});

describe("patternSuggestions", () => {
  test("offers workflow:* first, then one exact pattern per workflow, sorted and deduplicated", () => {
    expect(patternSuggestions(["report", "cleanup", "report"])).toEqual([
      "workflow:*",
      "workflow:cleanup",
      "workflow:report",
    ]);
  });

  test("every suggestion is accepted by the allow check", () => {
    for (const pattern of patternSuggestions(["cleanup"])) {
      expect(createAllowCheck([pattern])("cleanup")).toBe(true);
    }
  });
});

describe("allowsAll", () => {
  test("true only for an empty list or a match-all pattern", () => {
    expect(allowsAll([])).toBe(true);
    expect(allowsAll(["*"])).toBe(true);
    expect(allowsAll(["workflow:a", "workflow:*"])).toBe(true);
    expect(allowsAll(["workflow:a*"])).toBe(false);
    expect(allowsAll(["workflow:a"])).toBe(false);
  });
});
