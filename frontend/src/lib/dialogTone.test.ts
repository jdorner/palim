import { describe, expect, test } from "bun:test";
import { dialogBandBackground, dialogBandSeparator, dialogToneColor } from "./dialogTone";

describe("dialogToneColor", () => {
  test("uses the light-mode palette color at shade 600 or darker", () => {
    expect(dialogToneColor("text-violet-500 dark:text-violet-300")).toBe("var(--color-violet-600)");
    expect(dialogToneColor("text-teal-600 dark:text-teal-400")).toBe("var(--color-teal-600)");
    expect(dialogToneColor("text-pink-700")).toBe("var(--color-pink-700)");
  });

  test("skips dark variants and finds the plain class anywhere in the list", () => {
    expect(dialogToneColor("dark:text-amber-300 text-amber-500")).toBe("var(--color-amber-600)");
  });

  test("returns undefined without a palette text color", () => {
    expect(dialogToneColor(undefined)).toBeUndefined();
    expect(dialogToneColor("")).toBeUndefined();
    expect(dialogToneColor("text-muted-foreground")).toBeUndefined();
    expect(dialogToneColor("bg-violet-500")).toBeUndefined();
    expect(dialogToneColor("dark:text-violet-300")).toBeUndefined();
  });
});

describe("dialogBandBackground / dialogBandSeparator", () => {
  test("the separator mixes in more of the tone than the band tint", () => {
    const share = (css: string) => Number(/ (\d+)%/.exec(css)?.[1]);
    const tone = "var(--color-amber-600)";
    expect(share(dialogBandSeparator(tone))).toBeGreaterThan(share(dialogBandBackground(tone)));
  });
});
