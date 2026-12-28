/**
 * Helpers for the `humanTask` workflow node.
 *
 * A `humanTask` node creates a task in the portal (via `ctx.internal.hitl`)
 * and parks its branch on an instance-scoped signal that only the HITL
 * service may deliver. The coordinator registers the node; this module holds
 * the pure parts: template resolution of the task fields, the step result
 * shape, and the built-in output schema used for template validation and
 * autocomplete.
 *
 * @module
 */

import type { HitlApi, HitlTaskRecord } from "@ext/types";
import { formDataSchema, normalizeForm, prefill } from "@shared/forms";
import { DEFAULT_HUMAN_TASK_OUTCOMES, WORKFLOW_TASK_SOURCE } from "@shared/portal";
import type { OutputSchema } from "@shared/workflows";
import type { DagHumanTaskStep } from "./schemas";
import { resolveTemplates, type TemplateContext } from "./template";

/** Signal event name of `humanTask` nodes (instance-scoped, never emitted). */
export const HUMAN_TASK_SIGNAL_EVENT = "hitl.task";

/** HITL source kind used for workflow tasks. */
export { WORKFLOW_TASK_SOURCE };

/** The result a `humanTask` step produces (its `steps.<slug>.result`). */
export interface HumanTaskStepResult {
  /** The chosen outcome ID, or `expired` when the task timed out with `onTimeout: "expire"`. */
  outcome: string;
  /** Form data (null without a form or when expired). */
  data: unknown;
  /** The comment (null when none was given). */
  comment: string | null;
  /** Who answered (null when expired or the user no longer exists). */
  respondedBy: { id: string; username: string; displayName: string | null } | null;
  /** Answer timestamp (epoch ms). */
  respondedAt: number;
  /** The task ID. */
  taskId: string;
}

/** The task fields after template resolution. */
export interface ResolvedHumanTaskFields {
  title: string;
  body: string;
  context: Record<string, unknown> | null;
  assignees: { users: string[]; roles: string[] };
  /** The form with its `initial` values and `layout` resolved; null without a form. */
  form: Record<string, unknown> | null;
  /** Prefilled values that do not fit their field, by field key (the task shows them as hints). */
  unfitInitial: Record<string, string>;
  /** Hints for the log, such as a missing field of the loop variable. */
  notices: string[];
}

/**
 * Matches a `secret.` or `env.` reference in a template. Prefilled values end
 * up in the browser, so they must not contain either.
 */
const GUARDED_REFERENCE = /\{\{[^}]*?(?<![A-Za-z0-9_$.])(secret|env)\s*\./;

/**
 * Whether a text refers to `secret` or `env` in a template.
 *
 * @param text - The text
 * @returns The namespace referred to, or null
 */
export function guardedReference(text: string): string | null {
  return GUARDED_REFERENCE.exec(text)?.[1] ?? null;
}

/**
 * Resolves the templates of a form's `initial` values and `layout` texts, file
 * lists and table rows.
 */
async function resolveForm(
  form: Record<string, unknown> | undefined,
  ctx: TemplateContext,
  found: Findings,
): Promise<Record<string, unknown> | null> {
  if (!form) return null;
  const out = { ...form };
  const initial = form.initial;
  if (initial && typeof initial === "object" && !Array.isArray(initial)) {
    const resolved: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(initial)) {
      const guarded = guardedReference(JSON.stringify(value) ?? "");
      if (guarded) {
        found.problems.push(`form.initial.${key} must not use "${guarded}"`);
        continue;
      }
      resolved[key] = await resolveDeep(value, ctx, found);
    }
    out.initial = resolved;
  }
  if (Array.isArray(form.layout)) {
    const guarded = guardedReference(JSON.stringify(form.layout));
    if (guarded) found.problems.push(`form.layout must not use "${guarded}"`);
    else out.layout = await resolveDeep(form.layout, ctx, found);
  }
  return out;
}

/** What resolving the fields of a task turns up. */
interface Findings {
  /** Unresolved expressions and forbidden references; they fail the step. */
  problems: string[];
  /** Hints for the log. */
  notices: string[];
}

/** Resolves one template string, collecting unresolved expressions. */
async function resolveOne(template: string, ctx: TemplateContext, found: Findings): Promise<string> {
  const { resolved, warnings, notices } = await resolveTemplates(template, ctx);
  found.problems.push(...warnings);
  found.notices.push(...notices);
  return resolved;
}

/** Resolves templates in every string of a JSON-like value. */
async function resolveDeep(value: unknown, ctx: TemplateContext, found: Findings): Promise<unknown> {
  if (typeof value === "string") return resolveOne(value, ctx, found);
  if (Array.isArray(value)) return Promise.all(value.map((v) => resolveDeep(v, ctx, found)));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = await resolveDeep(v, ctx, found);
    return out;
  }
  return value;
}

/**
 * Resolves the templated fields of a `humanTask` step.
 *
 * Assignee entries may resolve to comma-separated lists (e.g. from a variable
 * holding several usernames); empty entries are dropped.
 *
 * @param step - The step definition
 * @param ctx - The run's template context
 * @returns The resolved fields
 * @throws Error listing the unresolved expressions, if any
 */
export async function resolveHumanTaskFields(
  step: DagHumanTaskStep,
  ctx: TemplateContext,
): Promise<ResolvedHumanTaskFields> {
  const found: Findings = { problems: [], notices: [] };
  const title = (await resolveOne(step.title, ctx, found)).trim();
  const body = step.body ? await resolveOne(step.body, ctx, found) : "";
  const context = step.context ? ((await resolveDeep(step.context, ctx, found)) as Record<string, unknown>) : null;

  const expand = async (entries: string[] | undefined): Promise<string[]> => {
    const out: string[] = [];
    // A missing field of the loop variable must fail here: the task would reach nobody.
    const strict: Findings = { problems: found.problems, notices: found.problems };
    for (const entry of entries ?? []) {
      for (const part of (await resolveOne(entry, ctx, strict)).split(",")) {
        const trimmed = part.trim();
        if (trimmed) out.push(trimmed);
      }
    }
    return [...new Set(out)];
  };
  const assignees = { users: await expand(step.assignees.users), roles: await expand(step.assignees.roles) };
  const form = await resolveForm(step.form, ctx, found);

  if (found.problems.length > 0) {
    throw new Error(`Unresolved template expressions: ${found.problems.join("; ")}`);
  }
  const unfitInitial = prefill(normalizeForm(form)).hints;
  return { title, body, context, assignees, form, unfitInitial, notices: found.notices };
}

/**
 * Builds the step result for a completed task.
 *
 * @param task - The completed task
 * @param hitl - For describing the responding user
 * @returns The step result
 */
export function completedResult(task: HitlTaskRecord, hitl: Pick<HitlApi, "describeUser">): HumanTaskStepResult {
  return {
    outcome: task.outcome ?? "",
    data: task.response ?? null,
    comment: task.comment,
    respondedBy: task.completedBy ? hitl.describeUser(task.completedBy) : null,
    respondedAt: task.completedAt ?? Date.now(),
    taskId: task.id,
  };
}

/**
 * Builds the step result for a task that expired with `onTimeout: "expire"`.
 *
 * @param taskId - The task ID
 * @param at - Expiry timestamp (epoch ms)
 * @returns The step result
 */
export function expiredResult(taskId: string, at: number): HumanTaskStepResult {
  return { outcome: "expired", data: null, comment: null, respondedBy: null, respondedAt: at, taskId };
}

/**
 * The values a `humanTask` step's `outcome` result can take: the declared
 * outcome ids (the default approve / reject when none are declared), plus
 * `expired` when the step has a `timeout` and `onTimeout` is `"expire"`
 * (without a timeout the task never expires).
 *
 * @param step - The step definition
 * @returns The possible outcome values, in declaration order
 */
export function humanTaskOutcomeIds(step: Pick<DagHumanTaskStep, "outcomes" | "timeout" | "onTimeout">): string[] {
  const ids = (step.outcomes ?? DEFAULT_HUMAN_TASK_OUTCOMES).map((o) => o.id);
  if (step.timeout && step.onTimeout === "expire") ids.push("expired");
  return ids;
}

/**
 * The built-in output schema of a `humanTask` step, for template validation
 * and autocomplete. `outcome` enumerates the declared outcomes (plus
 * `expired` with a `timeout` and `onTimeout: "expire"`); `data` follows the form.
 *
 * @param step - The step definition
 * @returns The JSON Schema of the step result
 */
export function humanTaskOutputSchema(step: DagHumanTaskStep): OutputSchema {
  const outcomeIds = humanTaskOutcomeIds(step);
  const form = normalizeForm(step.form);
  return {
    type: "object",
    properties: {
      outcome: { type: "string", enum: outcomeIds },
      data: form ? formDataSchema(form) : {},
      comment: { type: "string" },
      respondedBy: {
        type: "object",
        properties: {
          id: { type: "string" },
          username: { type: "string" },
          displayName: { type: "string" },
        },
      },
      respondedAt: { type: "number" },
      taskId: { type: "string" },
    },
  } as OutputSchema;
}
