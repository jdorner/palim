import { describe, expect, test } from "bun:test";
import {
  generateWebhookSecret,
  initialPayload,
  joinInterval,
  notifyWebhooksChanged,
  onWebhooksChanged,
  previewQuery,
  proposalNumber,
  splitInterval,
} from "./triggerCards";

describe("trigger card helpers", () => {
  test("reads number fields of a proposal defensively", () => {
    expect(proposalNumber({ every: 60_000, limit: "3" }, "every")).toBe(60_000);
    expect(proposalNumber({ limit: "3" }, "limit")).toBeUndefined();
    expect(proposalNumber({ every: Number.NaN }, "every")).toBeUndefined();
  });

  test("splits an interval into its largest even unit and back", () => {
    expect(splitInterval(3_600_000)).toEqual({ amount: 1, unit: "h" });
    expect(splitInterval(900_000)).toEqual({ amount: 15, unit: "min" });
    expect(splitInterval(90_000)).toEqual({ amount: 90, unit: "s" });
    expect(joinInterval(15, "min")).toBe(900_000);
    expect(joinInterval(0, "s")).toBeUndefined();
  });

  test("builds the preview query for a pattern or an interval", () => {
    expect(previewQuery({ pattern: "0 9 * * *", tz: "Europe/Berlin" }, 3)).toBe(
      "pattern=0+9+*+*+*&tz=Europe%2FBerlin&count=3",
    );
    expect(previewQuery({ every: 60_000, tz: "UTC" }, 3)).toBe("every=60000&count=3");
  });

  test("generates a hex secret of the requested strength", () => {
    const secret = generateWebhookSecret();
    expect(secret).toMatch(/^[0-9a-f]{48}$/);
    expect(generateWebhookSecret()).not.toBe(secret);
  });

  test("starts a run form from the skeleton with the proposal over it", () => {
    expect(initialPayload({ customer: "string", amount: "number" }, { customer: "ACME" })).toEqual({
      customer: "ACME",
      amount: 0,
    });
    expect(initialPayload(undefined, undefined)).toEqual({});
  });

  test("tells webhook subscribers about changes until they unsubscribe", () => {
    let calls = 0;
    const off = onWebhooksChanged(() => calls++);
    notifyWebhooksChanged();
    off();
    notifyWebhooksChanged();
    expect(calls).toBe(1);
  });
});
