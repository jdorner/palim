import { describe, expect, test } from "bun:test";
import {
  consumerPatternSuggestions,
  matchesPattern,
  missingConsumerPatterns,
  staticConsumerPatterns,
  unmatchedConsumerPatterns,
} from "./consumers";

describe("matchesPattern", () => {
  test("exact match returns true", () => {
    expect(matchesPattern("ext:telegram", "ext:telegram")).toBe(true);
  });

  test("exact mismatch returns false", () => {
    expect(matchesPattern("ext:telegram", "ext:webhooks")).toBe(false);
  });

  test("global wildcard matches anything", () => {
    expect(matchesPattern("ext:telegram", "*")).toBe(true);
    expect(matchesPattern("workflow:daily-lint", "*")).toBe(true);
    expect(matchesPattern("core:boot", "*")).toBe(true);
  });

  test("prefix wildcard matches same prefix", () => {
    expect(matchesPattern("workflow:daily-lint", "workflow:*")).toBe(true);
    expect(matchesPattern("workflow:gitea-check", "workflow:*")).toBe(true);
  });

  test("prefix wildcard does not match different prefix", () => {
    expect(matchesPattern("ext:telegram", "workflow:*")).toBe(false);
  });

  test("partial name is not a match without wildcard", () => {
    expect(matchesPattern("ext:telegram-bot", "ext:telegram")).toBe(false);
  });
});

describe("missingConsumerPatterns", () => {
  test("returns proposed patterns no existing pattern covers", () => {
    expect(missingConsumerPatterns(["workflow:a"], ["workflow:a", "workflow:b"])).toEqual(["workflow:b"]);
  });

  test("wildcards cover narrower patterns", () => {
    expect(missingConsumerPatterns(["workflow:*"], ["workflow:daily", "workflow:*"])).toEqual([]);
    expect(missingConsumerPatterns(["*"], ["agent:sandbox", "*"])).toEqual([]);
  });

  test("a narrower pattern does not cover a wider one", () => {
    expect(missingConsumerPatterns(["workflow:daily"], ["workflow:*", "*"])).toEqual(["workflow:*", "*"]);
  });

  test("drops invalid and duplicate patterns", () => {
    expect(missingConsumerPatterns([], ["Bad Pattern", "workflow:x", "workflow:x"])).toEqual(["workflow:x"]);
  });
});

describe("consumerPatternSuggestions", () => {
  const known = { workflows: ["weekly", "daily-report", "Bad Name"], extensions: ["telegram", "mcp"] };

  test("lists wildcards, then workflows, the agent and extensions for a connection", () => {
    expect(consumerPatternSuggestions("connection", known)).toEqual([
      "*",
      "workflow:*",
      "workflow:daily-report",
      "workflow:weekly",
      "agent:*",
      "agent:sandbox",
      "ext:*",
      "ext:mcp",
      "ext:telegram",
    ]);
  });

  test("leaves the agent out for a secret", () => {
    const suggestions = consumerPatternSuggestions("secret", known);
    expect(suggestions.some((pattern) => pattern.startsWith("agent:"))).toBe(false);
    expect(suggestions).toContain("workflow:weekly");
  });

  test("every static pattern is suggested somewhere", () => {
    const all = new Set([
      ...consumerPatternSuggestions("connection", { workflows: [], extensions: [] }),
      ...consumerPatternSuggestions("secret", { workflows: [], extensions: [] }),
    ]);
    expect([...all].sort()).toEqual(staticConsumerPatterns().sort());
  });
});

describe("unmatchedConsumerPatterns", () => {
  const known = { workflows: ["daily-report"], extensions: ["mcp"] };

  test("reports exact patterns that name no existing consumer", () => {
    expect(
      unmatchedConsumerPatterns(
        "connection",
        ["workflow:daly-report", "workflow:daily-report", "ext:mcp", "ext:gone", "agent:sandbox", "agent:other"],
        known,
      ),
    ).toEqual(["workflow:daly-report", "ext:gone", "agent:other"]);
  });

  test("never reports wildcards or invalid patterns", () => {
    expect(unmatchedConsumerPatterns("connection", ["*", "workflow:*", "foo:*", "Bad Pattern"], known)).toEqual([]);
  });

  test("the agent does not read global secrets", () => {
    expect(unmatchedConsumerPatterns("secret", ["agent:sandbox"], known)).toEqual(["agent:sandbox"]);
  });
});
