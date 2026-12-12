import { describe, expect, test } from "bun:test";
import { parseRunRef, runHref, workflowHref } from "./presentLinks";

describe("present links", () => {
  test("build the workflow and run pages", () => {
    expect(workflowHref("daily report")).toBe("#/workflows/daily%20report");
    expect(runHref("daily", "abc")).toBe("#/workflows/daily/runs/abc");
  });

  test("split a run ref into workflow and run ID", () => {
    expect(parseRunRef("daily/abc")).toEqual({ workflowName: "daily", runId: "abc" });
    expect(parseRunRef("abc")).toEqual({ runId: "abc" });
    expect(parseRunRef("/abc")).toEqual({ runId: "abc" });
  });
});
