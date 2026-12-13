import { describe, expect, test } from "bun:test";
import en from "../../locales/en.json";
import { consumerPatternDescriptionKey, undescribedStaticPatterns } from "./consumerPatterns";

/**
 * Looks up a dotted key in a message catalog.
 *
 * @param key - The key, e.g. `consumerPatterns.describe.any`
 * @returns The message, or undefined when absent
 */
function message(key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
}

describe("consumer pattern descriptions", () => {
  test("every static pattern of shared/consumers.ts has a description", () => {
    expect(undescribedStaticPatterns()).toEqual([]);
  });

  test("describes static patterns, workflows and extensions with existing keys", () => {
    for (const pattern of ["*", "workflow:*", "agent:*", "agent:sandbox", "ext:*", "workflow:daily", "ext:mcp"]) {
      const key = consumerPatternDescriptionKey(pattern);
      expect(key).toBeDefined();
      expect(typeof message(key ?? "")).toBe("string");
    }
  });

  test("has no description for an unknown prefix", () => {
    expect(consumerPatternDescriptionKey("foo:bar")).toBeUndefined();
  });
});
