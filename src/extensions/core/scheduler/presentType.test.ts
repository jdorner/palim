import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PresentEntry } from "@shared/present";
import { buildPresentCommand } from "@src/present";
import type { CommandContext } from "just-bash";
import { describeRepeat, nextRuns, registerSchedulePresentType, scheduleProposalProblem } from "./presentType";

const ctx = {} as CommandContext;

/** 2026-12-08 10:30 UTC, a Tuesday. */
const FROM = Date.UTC(2026, 11, 8, 10, 30);

let unregister: () => void;

beforeEach(() => {
  unregister = registerSchedulePresentType({
    getSchedule: async (id) =>
      id === "mornings" ? { name: "Mornings", pattern: "0 9 * * *", tz: "UTC", next: Date.UTC(2026, 11, 9, 9) } : null,
  });
});

afterEach(() => unregister());

describe("nextRuns", () => {
  test("lists the next runs of a cron pattern in its timezone", () => {
    expect(nextRuns({ pattern: "0 9 * * 1-5", tz: "UTC" }, 3, FROM)).toEqual([
      Date.UTC(2026, 11, 9, 9),
      Date.UTC(2026, 11, 10, 9),
      Date.UTC(2026, 11, 11, 9),
    ]);
    expect(nextRuns({ pattern: "0 9 * * *", tz: "Europe/Berlin" }, 1, FROM)).toEqual([Date.UTC(2026, 11, 9, 8)]);
  });

  test("lists the next runs of an interval", () => {
    expect(nextRuns({ every: 60_000 }, 2, FROM)).toEqual([FROM + 60_000, FROM + 120_000]);
  });

  test("throws for a bad pattern, timezone or interval", () => {
    expect(() => nextRuns({ pattern: "bogus" }, 1, FROM)).toThrow("Invalid cron expression");
    expect(() => nextRuns({ pattern: "0 9 * * *", tz: "Nope/X" }, 1, FROM)).toThrow("unknown time zone");
    expect(() => nextRuns({ every: 10 }, 1, FROM)).toThrow("at least 1000 ms");
  });
});

describe("schedule proposals", () => {
  test("need a valid ID and either a pattern or an interval", () => {
    expect(scheduleProposalProblem("Bad ID", { pattern: "0 9 * * *" })).toContain("invalid schedule ID");
    expect(scheduleProposalProblem("new", undefined)).toContain("Schedule not found: new");
    expect(scheduleProposalProblem("new", { pattern: "0 9 * * *", every: 60_000 })).toContain("not both");
    expect(scheduleProposalProblem("new", { pattern: "61 9 * * *" })).toContain("Invalid cron");
    expect(scheduleProposalProblem("new", { pattern: "0 9 * * *", tz: "Europe/Berlin" })).toBeUndefined();
  });

  test("describe their repeat", () => {
    expect(describeRepeat({ pattern: "0 9 * * *", tz: "Europe/Berlin" })).toBe('cron "0 9 * * *" (Europe/Berlin)');
    expect(describeRepeat({ every: 900_000 })).toBe("every 15 min");
  });
});

describe("schedule card type", () => {
  test("present shows an existing schedule with its next run", async () => {
    const buffer: PresentEntry[] = [];
    const result = await buildPresentCommand(buffer)(["schedule", "mornings"], ctx);
    expect(result.exitCode).toBe(0);
    expect(buffer[0]?.summary).toBe(
      'Schedule mornings "Mornings": cron "0 9 * * *" (UTC), next run 2026-12-09T09:00:00.000Z',
    );
  });

  test("present records a proposal and refuses a missing schedule without one", async () => {
    const buffer: PresentEntry[] = [];
    const present = buildPresentCommand(buffer);
    const ok = await present(["schedule", "hourly", "--data", '{"every":3600000}'], ctx);
    expect(ok.exitCode).toBe(0);
    expect(buffer[0]).toMatchObject({ type: "schedule", ref: "hourly", data: { every: 3_600_000 } });
    expect(buffer[0]?.summary).toStartWith("Proposed schedule hourly: every 1 h, first run ");

    const missing = await present(["schedule", "hourly"], ctx);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("pass --data with a cron");
  });
});
