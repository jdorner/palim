import { describe, expect, it } from "bun:test";
import * as fc from "fast-check";
import { formatGlobalKey, GLOBAL_KEY_PATTERN } from "./globalKeys";

describe("formatGlobalKey", () => {
  it.each([
    ["my_token", "MY_TOKEN"],
    ["my api-token", "MY_API_TOKEN"],
    ["s3_key", "S3_KEY"],
    ["1_key", "KEY"],
    ["_key", "KEY"],
    ["a.b/c$ä", "ABC"],
    ["MY_TOKEN_", "MY_TOKEN_"],
    ["123", ""],
    ["a".repeat(70), "A".repeat(64)],
  ])("formats %p as %p", (text, key) => {
    expect(formatGlobalKey(text)).toBe(key);
  });

  it("always yields a valid key or an empty string", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 100 }), (text) => {
        const key = formatGlobalKey(text);
        expect(key === "" || GLOBAL_KEY_PATTERN.test(key)).toBe(true);
      }),
    );
  });

  it("keeps valid keys unchanged", () => {
    fc.assert(
      fc.property(fc.stringMatching(GLOBAL_KEY_PATTERN), (key) => {
        expect(formatGlobalKey(key)).toBe(key);
      }),
    );
  });
});
