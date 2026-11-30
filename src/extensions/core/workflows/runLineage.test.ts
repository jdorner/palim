import { describe, expect, test } from "bun:test";
import { childDispatchDepth, DispatchDepthError, MAX_DISPATCH_DEPTH, runInRunScope } from "./runLineage";

describe("childDispatchDepth", () => {
  test("is 0 outside any run's step", () => {
    expect(childDispatchDepth("w")).toBe(0);
  });

  test("is one more than the executing run's depth, across awaits", async () => {
    const depth = await runInRunScope("run-1", 3, async () => {
      await Bun.sleep(1);
      return childDispatchDepth("w");
    });
    expect(depth).toBe(4);
  });

  test("allows the maximum depth and refuses one more", () => {
    expect(runInRunScope("run-1", MAX_DISPATCH_DEPTH - 1, () => childDispatchDepth("w"))).toBe(MAX_DISPATCH_DEPTH);
    expect(() => runInRunScope("run-9", MAX_DISPATCH_DEPTH, () => childDispatchDepth("loop"))).toThrow(
      DispatchDepthError,
    );
    expect(() => runInRunScope("run-9", MAX_DISPATCH_DEPTH, () => childDispatchDepth("loop"))).toThrow(
      'Refusing to start workflow "loop" from run run-9',
    );
  });
});
