/**
 * Checks the forms of a workflow: the portal trigger's `form` and the `form`
 * of `humanTask` steps.
 *
 * A form in the versioned format must be valid, or the workflow is refused. A
 * plain JSON Schema, the notation from before the format had versions, stays
 * loadable whatever it contains; its problems are warnings.
 *
 * @module
 */

import { checkForm, isVersionedForm, normalizeForm, prefill, walkLayout } from "@shared/forms";
import type { TemplateWarning } from "./dagTemplateValidation";
import { guardedReference } from "./humanTask";
import type { DagWorkflowDefinition } from "./schemas";

/** Whether a value contains a template expression. */
const hasTemplate = (value: unknown) => (JSON.stringify(value) ?? "").includes("{{");

/**
 * Problems of a form's `initial` values. A portal form has no run yet, so its
 * values are fixed; a task's values may be templates, but never `secret` or
 * `env`, because prefilled values end up in the browser. A fixed value must fit
 * its field (a template's result is only known when the task is created).
 *
 * @param form - The form as authored
 * @param field - Where the form is (for messages)
 * @param templates - Whether templates are available
 * @returns The messages
 */
function initialProblems(form: unknown, field: string, templates: boolean): string[] {
  const spec = normalizeForm(form);
  const initial = spec?.initial;
  if (!initial || typeof initial !== "object" || Array.isArray(initial)) return [];
  const messages: string[] = [];
  const fixed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(initial)) {
    const place = `${field}.initial.${key}`;
    const guarded = guardedReference(JSON.stringify(value) ?? "");
    if (!templates && hasTemplate(value)) {
      messages.push(`${place}: templates are not available here, there is no run yet; use a fixed value`);
    } else if (guarded) {
      messages.push(`${place}: "${guarded}" cannot be used in a form, its values are shown in the browser`);
    } else if (!hasTemplate(value)) {
      fixed[key] = value;
    }
  }
  const { hints } = prefill({ ...spec, initial: fixed });
  for (const key of Object.keys(hints)) {
    if (Object.hasOwn(fixed, key)) {
      messages.push(`${field}.initial.${key}: ${JSON.stringify(fixed[key])} is not a valid value of this field`);
    }
  }
  return messages;
}

/**
 * Problems of a form's `layout`. A portal form has no run yet: its layout has
 * no templates and no files (there is nothing to show yet), and a table's rows
 * are a fixed list. A task's layout may use templates, but never `secret` or
 * `env`, because it is shown in the browser.
 *
 * @param form - The form as authored
 * @param field - Where the form is (for messages)
 * @param templates - Whether templates are available
 * @returns The messages
 */
function layoutProblems(form: unknown, field: string, templates: boolean): string[] {
  const layout = normalizeForm(form)?.layout;
  if (!Array.isArray(layout)) return [];
  const messages: string[] = [];
  const guarded = guardedReference(JSON.stringify(layout));
  if (guarded) messages.push(`${field}.layout: "${guarded}" cannot be used in a form, it is shown in the browser`);
  if (templates) return messages;
  if (hasTemplate(layout)) {
    messages.push(`${field}.layout: templates are not available here, there is no run yet; use fixed text`);
  }
  walkLayout(layout, (item) => {
    const block = item as { type?: unknown; rows?: unknown };
    if (block.type === "files") {
      messages.push(
        `${field}.layout: a files block is only available in a humanTask form; a portal start has no files yet`,
      );
    }
    if (block.type === "table" && !Array.isArray(block.rows)) {
      messages.push(`${field}.layout: the rows of a table must be a fixed list of objects here`);
    }
  });
  return messages;
}

/** A problem of one form. */
interface WorkflowFormProblem {
  /** The step, or "" for the trigger. */
  stepSlug: string;
  /** The field holding the form. */
  field: string;
  /** What is wrong, including where in the form. */
  message: string;
  /** Whether the workflow must not be saved like this. */
  blocking: boolean;
}

/**
 * Checks every form of a workflow.
 *
 * @param definition - The workflow definition
 * @returns The problems found
 */
export function findFormProblems(definition: DagWorkflowDefinition): WorkflowFormProblem[] {
  const problems: WorkflowFormProblem[] = [];
  const check = (stepSlug: string, field: string, form: unknown, templates: boolean) => {
    if (form === undefined) return;
    const found = checkForm(form);
    for (const problem of found) {
      const place = problem.path ? `${field}.${problem.path}` : field;
      problems.push({
        stepSlug,
        field,
        message: `${place}: ${problem.message}`,
        blocking: isVersionedForm(form),
      });
    }
    if (found.length > 0) return;
    for (const message of [...initialProblems(form, field, templates), ...layoutProblems(form, field, templates)]) {
      problems.push({ stepSlug, field, message, blocking: true });
    }
  };
  if (definition.trigger.type === "portal") {
    check("", "trigger.portal.form", definition.trigger.portal?.form, false);
  }
  for (const [slug, step] of Object.entries(definition.steps)) {
    if (step.type === "humanTask") check(slug, "form", (step as { form?: unknown }).form, true);
  }
  return problems;
}

/**
 * Warnings about plain JSON Schema forms: keywords and field types the portal
 * ignores or cannot show.
 *
 * @param definition - The workflow definition
 * @returns The warnings
 */
export function getFormWarnings(definition: DagWorkflowDefinition): TemplateWarning[] {
  return findFormProblems(definition)
    .filter((p) => !p.blocking)
    .map(({ stepSlug, field, message }) => ({ stepSlug, field, message }));
}
