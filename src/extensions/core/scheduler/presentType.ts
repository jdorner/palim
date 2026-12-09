/**
 * Chat card type of the scheduler extension: `schedule`. The card shows an
 * existing schedule, or a form prefilled from the agent's proposal (cron
 * pattern or interval) that the user checks and creates (see ARCHITECTURE.md,
 * "Chat cards").
 *
 * @module
 */

import { type Static, Type } from "@sinclair/typebox";
import { registerPresentType } from "@src/present";

/** Valid ID of a proposed schedule (it becomes a workflow's trigger ref). */
export const SCHEDULE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Shortest interval a proposal may use (same as the create route). */
const MIN_EVERY_MS = 1000;

/** How many upcoming runs a preview lists at most. */
export const PREVIEW_MAX = 10;

/** Proposal of a `schedule` card. */
export const ScheduleProposal = Type.Object(
  {
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 200, description: "Human-readable label" })),
    description: Type.Optional(Type.String({ maxLength: 500 })),
    pattern: Type.Optional(
      Type.String({ minLength: 1, maxLength: 100, description: "Cron (minute hour day month weekday)" }),
    ),
    every: Type.Optional(Type.Integer({ minimum: MIN_EVERY_MS, description: "Interval in ms" })),
    tz: Type.Optional(Type.String({ minLength: 1, maxLength: 64, description: "IANA timezone, e.g. Europe/Berlin" })),
    limit: Type.Optional(Type.Integer({ minimum: 1, description: "Max number of runs" })),
  },
  { additionalProperties: false },
);

/** A schedule as the card type reads it. */
export interface ScheduleFacts {
  /** Human-readable label. */
  name: string;
  /** Cron pattern, if any. */
  pattern?: string;
  /** Interval in ms, if any. */
  every?: number;
  /** IANA timezone of the pattern. */
  tz?: string;
  /** Next run (ms epoch), 0 when none. */
  next: number;
}

/** What the card type reads from the extension. */
export interface SchedulePresentDeps {
  /** A schedule by ID, or null. */
  getSchedule: (id: string) => Promise<ScheduleFacts | null>;
}

/**
 * Lists the next runs of a cron pattern or an interval.
 *
 * Only five-field cron patterns are accepted (minute hour day month weekday,
 * or a shortcut such as `@daily`); that is what `Bun.cron.parse` reads.
 *
 * @param spec - The pattern or interval, and the pattern's timezone
 * @param count - How many runs to list (at most {@link PREVIEW_MAX})
 * @param from - Start time (ms epoch)
 * @returns The run times (ms epoch); fewer when the pattern ends
 * @throws {Error} If the pattern, interval or timezone is invalid
 */
export function nextRuns(
  spec: { pattern?: string; every?: number; tz?: string },
  count: number,
  from = Date.now(),
): number[] {
  const n = Math.max(1, Math.min(PREVIEW_MAX, Math.floor(count)));
  if (spec.pattern !== undefined) {
    const runs: number[] = [];
    let cursor = from;
    for (let i = 0; i < n; i++) {
      const next = Bun.cron.parse(spec.pattern, cursor, spec.tz ? { tz: spec.tz } : undefined);
      if (!next) break;
      runs.push(next.getTime());
      cursor = next.getTime();
    }
    return runs;
  }
  if (spec.every === undefined || !Number.isFinite(spec.every) || spec.every < MIN_EVERY_MS) {
    throw new Error(`Provide a cron pattern or an interval of at least ${MIN_EVERY_MS} ms`);
  }
  return Array.from({ length: n }, (_, i) => from + spec.every! * (i + 1));
}

/**
 * Describes when a schedule runs, e.g. `cron "0 9 * * 1-5" (Europe/Berlin)`
 * or `every 15 min`.
 *
 * @param spec - Pattern or interval, and timezone
 * @returns The description
 */
export function describeRepeat(spec: { pattern?: string; every?: number; tz?: string }): string {
  if (spec.pattern) return `cron "${spec.pattern}"${spec.tz ? ` (${spec.tz})` : ""}`;
  if (!spec.every) return "no repeat";
  const seconds = spec.every / 1000;
  if (seconds < 60) return `every ${seconds} s`;
  if (seconds < 3600) return `every ${seconds / 60} min`;
  return `every ${seconds / 3600} h`;
}

/**
 * Checks a proposal for a schedule that does not exist yet.
 *
 * @param id - The proposed schedule ID
 * @param data - The proposal
 * @returns An error message for the agent, or undefined when the proposal is usable
 */
export function scheduleProposalProblem(
  id: string,
  data: Static<typeof ScheduleProposal> | undefined,
): string | undefined {
  if (!SCHEDULE_ID_RE.test(id)) {
    return `invalid schedule ID "${id}" (lowercase letters, digits, dashes and underscores)`;
  }
  if (!data || (data.pattern === undefined && data.every === undefined)) {
    return `Schedule not found: ${id}. To propose a new one, pass --data with a cron "pattern" or an "every" interval in ms.`;
  }
  if (data.pattern !== undefined && data.every !== undefined) return 'pass either "pattern" or "every", not both';
  try {
    nextRuns(data, 1);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return undefined;
}

/**
 * Registers the `schedule` card type.
 *
 * @param deps - Lookup of schedules
 * @returns A function that unregisters the type again
 * @throws {Error} If a type of the same name is already registered
 */
export function registerSchedulePresentType(deps: SchedulePresentDeps): () => void {
  return registerPresentType("schedule", {
    description:
      "A schedule (a schedule trigger's ref) with its next runs; the user can run it now. If it does not exist, pass a proposal " +
      '(--data \'{"name":"Weekday mornings","pattern":"0 9 * * 1-5","tz":"Europe/Berlin"}\' or {"every":900000}): ' +
      "the user checks the next runs and creates it in the card.",
    refHint: "<schedule-id>",
    dataSchema: ScheduleProposal,
    validate: async (ref, data) => {
      if (await deps.getSchedule(ref)) return undefined;
      return scheduleProposalProblem(ref, data as Static<typeof ScheduleProposal> | undefined);
    },
    summarize: async (ref, data) => {
      const existing = await deps.getSchedule(ref);
      if (existing) {
        const next = existing.next > 0 ? `, next run ${new Date(existing.next).toISOString()}` : "";
        return `Schedule ${ref} "${existing.name}": ${describeRepeat(existing)}${next}`;
      }
      const proposal = (data ?? {}) as Static<typeof ScheduleProposal>;
      const [next] = nextRuns(proposal, 1);
      const nextText = next ? `, first run ${new Date(next).toISOString()}` : "";
      return `Proposed schedule ${ref}: ${describeRepeat(proposal)}${nextText}; the user can check it and create it in the card`;
    },
    notes: {
      create: "The user created schedule {ref}.",
      trigger: "The user ran schedule {ref} once now.",
    },
  });
}
