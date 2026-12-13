/**
 * Describes how often a schedule runs, for the schedules page and the
 * `schedule` chat card.
 *
 * @module
 */

import { t } from "../i18n.svelte";

/**
 * Describes a schedule's repeat: its cron pattern or its interval.
 *
 * @param schedule - Pattern or interval (ms) of the schedule
 * @returns The translated description, e.g. `cron: 0 9 * * *` or `every 15m`
 */
export function formatRepeat(schedule: { pattern?: string; every?: number }): string {
  if (schedule.pattern) return t("schedules.cron", { pattern: schedule.pattern });
  if (schedule.every) {
    const seconds = schedule.every / 1000;
    if (seconds < 60) return t("schedules.everySeconds", { n: seconds });
    const minutes = seconds / 60;
    if (minutes < 60) return t("schedules.everyMinutes", { n: minutes });
    const hours = minutes / 60;
    return t("schedules.everyHours", { n: hours });
  }
  return t("schedules.unknown");
}
