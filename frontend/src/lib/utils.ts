import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
import { isBuiltinTriggerType } from "$shared/workflows";
import { activeFormat, translateCore } from "./i18nCore";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Generates a UUID v4 string. Uses `crypto.randomUUID()` when available
 * (secure contexts). Falls back to a manual implementation
 * in non-secure contexts.
 * @returns A UUID v4 string
 */
export function uuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  // Fallback
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (+c ^ ((crypto.getRandomValues(new Uint8Array(1))[0] ?? 0) & (15 >> (+c / 4)))).toString(16),
  );
}

/**
 * Formats a Unix timestamp to a date/time string in the active UI locale.
 * @param ts - Timestamp in milliseconds
 * @param fallback - Text returned when the timestamp is missing or zero (default: localized "Never")
 * @returns Formatted date/time string
 */
export function formatTimestamp(ts: number | null | undefined, fallback?: string): string {
  if (!ts) return fallback ?? translateCore("common.never");
  return activeFormat().date(ts);
}

export interface AutomationStyle {
  /** Tailwind text color class for the automation type label. */
  color: string;
  /** Tailwind background color class for indicators (dots, badges). */
  bg: string;
  /** Tailwind border color class for indicators. */
  border: string;
  /** Phosphor icon component name hint (for reference). */
  icon: "timer" | "eye" | "link" | "flow" | "chat" | "cursor" | "camera" | "bell" | "default";
}

const DEFAULT_AUTOMATION_STYLE: AutomationStyle = {
  color: "text-muted-foreground",
  bg: "bg-muted-foreground",
  border: "border-muted-foreground",
  icon: "default",
};

const SCHEDULE_STYLE: AutomationStyle = {
  color: "text-blue-500 dark:text-blue-300",
  bg: "bg-blue-500 dark:bg-blue-300",
  border: "border-blue-500 dark:border-blue-300",
  icon: "timer",
};

/** Style metadata per automation type. Class names are spelled out so Tailwind can detect them. */
const AUTOMATION_STYLES: Record<string, AutomationStyle> = {
  schedule: SCHEDULE_STYLE,
  scheduler: SCHEDULE_STYLE,
  filewatcher: {
    color: "text-amber-500 dark:text-amber-300",
    bg: "bg-amber-500 dark:bg-amber-300",
    border: "border-amber-500 dark:border-amber-300",
    icon: "eye",
  },
  webhook: {
    color: "text-emerald-500 dark:text-emerald-300",
    bg: "bg-emerald-500 dark:bg-emerald-300",
    border: "border-emerald-500 dark:border-emerald-300",
    icon: "link",
  },
  workflow: {
    color: "text-violet-500 dark:text-violet-300",
    bg: "bg-violet-500 dark:bg-violet-300",
    border: "border-violet-500 dark:border-violet-300",
    icon: "flow",
  },
  chat: {
    color: "text-red-500 dark:text-red-300",
    bg: "bg-red-500 dark:bg-red-300",
    border: "border-red-500 dark:border-red-300",
    icon: "chat",
  },
  manual: {
    color: "text-fuchsia-400 dark:text-fuchsia-300",
    bg: "bg-fuchsia-400 dark:bg-fuchsia-300",
    border: "border-fuchsia-400 dark:border-fuchsia-300",
    icon: "cursor",
  },
  portal: {
    color: "text-sky-500 dark:text-sky-300",
    bg: "bg-sky-500 dark:bg-sky-300",
    border: "border-sky-500 dark:border-sky-300",
    icon: "camera",
  },
  mcp: {
    color: "text-violet-600 dark:text-violet-500",
    bg: "bg-violet-600 dark:bg-violet-500",
    border: "border-violet-600 dark:border-violet-500",
    icon: "cursor",
  },
};

/** Style of trigger types registered by extensions (icon: the registered one, else a bell). */
const EXTENSION_TRIGGER_STYLE: AutomationStyle = {
  color: "text-orange-500 dark:text-orange-300",
  bg: "bg-orange-500 dark:bg-orange-300",
  border: "border-orange-500 dark:border-orange-300",
  icon: "bell",
};

/**
 * Returns color and icon metadata for a workflow trigger type: the built-in
 * types have their own style, every other type is an extension's.
 * @param type - Trigger type (e.g. "schedule", "extension-update")
 * @returns Style metadata for rendering the trigger type
 */
export function triggerStyle(type: string): AutomationStyle {
  return isBuiltinTriggerType(type) ? automationStyle(type) : EXTENSION_TRIGGER_STYLE;
}

/**
 * Returns color and icon metadata for an automation type.
 * Colors use darker shades for light mode and lighter shades for dark mode.
 * @param type - Automation type string (e.g. "schedule", "filewatcher", "webhook", "workflow", "chat", "manual")
 * @returns Style metadata for rendering the automation type
 */
export function automationStyle(type: string): AutomationStyle {
  return (Object.hasOwn(AUTOMATION_STYLES, type) && AUTOMATION_STYLES[type]) || DEFAULT_AUTOMATION_STYLE;
}

/**
 * Checks whether a job status allows cancellation (the job has not finished yet).
 * @param status - Job status string
 * @returns true if the job can be cancelled
 */
export function isJobCancellable(status: string): boolean {
  return status === "active" || status === "waiting" || status === "delayed";
}

/**
 * Checks whether a job or workflow run status is finished, so it can be deleted.
 * @param status - Job or run status string
 * @returns true for completed and failed
 */
export function isFinished(status: string): boolean {
  return status === "completed" || status === "failed";
}

/**
 * Reads the error message of a failed API response (`{ error }` body), falling
 * back to the HTTP status.
 * @param res - The failed response
 * @returns The message
 */
export async function responseError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  return typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
}

/**
 * Checks whether a workflow run status allows cancellation.
 * @param status - Workflow run status string
 * @returns true if the run can be cancelled
 */
export function isRunCancellable(status: string): boolean {
  return (
    status === "active" ||
    status === "running" ||
    status === "waiting" ||
    status === "waiting-signal" ||
    status === "queued"
  );
}

/**
 * Normalizes a single step status into the canonical vocabulary used by
 * {@link aggregateStepStatus} and the status indicators (`StatusDot`).
 *
 * Step statuses reach the frontend in two vocabularies:
 * - Backend DAG runs (serialized from the run store) report
 *   "pending" | "running" | "completed" | "failed" | "dead".
 * - The graph renderer / WS store use
 *   "waiting" | "active" | "completed" | "failed" | "waiting-signal" | "skipped".
 *
 * This maps both onto a single set so aggregation and dot coloring behave the
 * same regardless of the source (e.g. the run list feeds raw DAG statuses,
 * where a live step is "running", not "active").
 *
 * @param status - Raw step status string.
 * @returns Canonical status string.
 */
function canonicalStepStatus(status: string): string {
  switch (status) {
    case "running":
      return "active";
    case "pending":
      return "waiting";
    case "dead":
      return "skipped";
    default:
      return status;
  }
}

/**
 * Computes an aggregate status from an array of step statuses.
 *
 * Priority: failed > waiting-signal > active > waiting/delayed > completed.
 *
 * Handles both status vocabularies (backend DAG "running"/"pending"/"dead" and
 * the graph "active"/"waiting"/"skipped") by normalizing each step first, so a
 * running run aggregates to "active" (blinking blue dot) and a finished run
 * that took a branch aggregates to "completed" (green dot).
 *
 * Steps that are "dead"/"skipped" (branches that were not taken in a
 * control-flow workflow) are ignored: they neither block completion nor count
 * as active work. A run is "completed" when every non-dead/non-skipped step is
 * completed, which mirrors the backend's run-completion rule where dead
 * branches do not prevent a run from finishing.
 *
 * @param steps - Array of step statuses
 * @returns Aggregated status string
 */
export function aggregateStepStatus(steps: Array<{ status: string }>): string {
  const statuses = steps.map((s) => canonicalStepStatus(s.status));
  if (statuses.some((s) => s === "failed")) return "failed";
  if (statuses.some((s) => s === "waiting-signal")) return "waiting-signal";
  if (statuses.some((s) => s === "active")) return "active";
  if (statuses.some((s) => s === "waiting" || s === "delayed")) return "waiting";
  // Dead/skipped steps (not-taken branches) do not block completion.
  const liveSteps = statuses.filter((s) => s !== "skipped");
  if (liveSteps.length > 0 && liveSteps.every((s) => s === "completed")) return "completed";
  return "unknown";
}

/**
 * The status a run shows next to its `StatusDot`: the run's own status in the
 * dot vocabulary, except that a running run that waits for a signal shows
 * "waiting-signal" (amber) instead of "active".
 *
 * @param status - The run's status (`running`, `completed`, `failed`, `cancelled`, ...)
 * @param steps - The run's step statuses
 * @returns The status for the dot and its label
 */
export function runDisplayStatus(status: string, steps: Array<{ status: string }>): string {
  const canonical = canonicalStepStatus(status);
  if (canonical !== "active") return canonical;
  return aggregateStepStatus(steps) === "waiting-signal" ? "waiting-signal" : "active";
}
