/**
 * Checks the forms of a workflow: the portal trigger's `fields` and the `form`
 * of `humanTask` steps.
 *
 * A form in the versioned format must be valid, or the workflow is refused. A
 * plain JSON Schema, the notation from before the format had versions, stays
 * loadable whatever it contains; its problems are warnings.
 *
 * @module
 */

import { checkForm, isVersionedForm } from "@shared/forms";
import type { TemplateWarning } from "./dagTemplateValidation";
import type { DagWorkflowDefinition } from "./schemas";

/** A problem of one form. */
interface WorkflowFormProblem {
  /** The step, or "" for the trigger. */
  stepSlug: string;
  /** The field holding the form. */
  field: string;
  /** What is wrong, including where in the form. */
  message: string;
  /** Whether the form is written in the versioned format. */
  versioned: boolean;
}

/**
 * Checks every form of a workflow.
 *
 * @param definition - The workflow definition
 * @returns The problems found
 */
export function findFormProblems(definition: DagWorkflowDefinition): WorkflowFormProblem[] {
  const problems: WorkflowFormProblem[] = [];
  const check = (stepSlug: string, field: string, form: unknown) => {
    if (form === undefined) return;
    for (const problem of checkForm(form)) {
      const place = problem.path ? `${field}.${problem.path}` : field;
      problems.push({
        stepSlug,
        field,
        message: `${place}: ${problem.message}`,
        versioned: isVersionedForm(form),
      });
    }
  };
  if (definition.trigger.type === "portal") check("", "trigger.portal.fields", definition.trigger.portal?.fields);
  for (const [slug, step] of Object.entries(definition.steps)) {
    if (step.type === "humanTask") check(slug, "form", (step as { form?: unknown }).form);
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
    .filter((p) => !p.versioned)
    .map(({ stepSlug, field, message }) => ({ stepSlug, field, message }));
}
