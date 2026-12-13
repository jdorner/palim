import { describe, expect, test } from "bun:test";
import { triggerRefHref } from "./triggerRefLinks";

describe("triggerRefHref", () => {
  test("links each built-in ref trigger type to the entry on its list page", () => {
    expect(triggerRefHref("webhook", "github-push")).toBe("#/webhooks/github-push");
    expect(triggerRefHref("schedule", "daily")).toBe("#/schedules/daily");
    expect(triggerRefHref("filewatcher", "inbox")).toBe("#/filewatchers/inbox");
  });

  test("encodes the ref as one path segment", () => {
    expect(triggerRefHref("schedule", "a/b c")).toBe("#/schedules/a%2Fb%20c");
  });

  test("has no link without a list page or a ref", () => {
    expect(triggerRefHref("manual", "x")).toBeNull();
    expect(triggerRefHref("extension-update", "x")).toBeNull();
    expect(triggerRefHref("webhook", "")).toBeNull();
    expect(triggerRefHref("webhook", undefined)).toBeNull();
  });
});
