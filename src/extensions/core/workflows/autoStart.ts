/**
 * Matching of trigger events with the workflows they start, and the warning
 * about steps that start a workflow which may not start on its own. Which
 * workflows may, and in which version, is decided in `startSelection.ts`.
 *
 * @module
 */

import type { TemplateWarning } from "./dagTemplateValidation";
import type { DagWorkflowDefinition } from "./schemas";
import type { StartBlocker } from "./startSelection";

/** Step type (registered by `core-wf-steps`) that dispatches the workflow named in its `workflowName`. */
const START_WORKFLOW_STEP = "start-workflow";

/**
 * Returns the workflows an event trigger starts.
 *
 * @param workflows - The definitions that may start automatically (`StartSelection.autoStartable`)
 * @param triggerType - The trigger type of the event (`webhook`, `schedule`, `filewatcher`, or an extension's type)
 * @param ref - The event's slug, matched against `trigger.ref`; undefined for a
 *   trigger type without refs, which matches every workflow of the type
 * @returns The matching workflows
 */
export function workflowsForTrigger(
  workflows: Iterable<DagWorkflowDefinition>,
  triggerType: string,
  ref: string | undefined,
): DagWorkflowDefinition[] {
  const matches: DagWorkflowDefinition[] = [];
  for (const wf of workflows) {
    if (wf.trigger.type !== triggerType) continue;
    if (ref === undefined || wf.trigger.ref === ref) matches.push(wf);
  }
  return matches;
}

/** What the user has to do before another workflow can start the target. */
const BLOCKER_MESSAGES: Record<StartBlocker, string> = {
  not_approved: "is not approved: this step fails until the user approves it and turns on its automatic starts",
  auto_start_off: "has its automatic starts turned off: this step fails until the user turns them on",
};

/**
 * Warns about `start-workflow` steps whose target may not start on its own:
 * the definition is valid, but the step fails on every run until the user
 * approves the target or switches it on. Templated names are resolved at run
 * time and are not checked.
 *
 * Advisory only: it must not block saving, since building two workflows
 * together and approving them later is normal.
 *
 * @param definition - The workflow definition to check
 * @param blockerOf - Tells why a loaded workflow cannot be started, or undefined
 * @returns One warning per step whose target cannot be started
 */
export function getStartTargetWarnings(
  definition: DagWorkflowDefinition,
  blockerOf: (name: string) => StartBlocker | undefined,
): TemplateWarning[] {
  const warnings: TemplateWarning[] = [];
  for (const [slug, stepDef] of Object.entries(definition.steps)) {
    if (stepDef.type !== START_WORKFLOW_STEP) continue;
    const target = (stepDef as Record<string, unknown>).workflowName;
    if (typeof target !== "string" || target.includes("{{")) continue;
    const blocker = blockerOf(target.trim());
    if (blocker) {
      warnings.push({
        stepSlug: slug,
        field: "workflowName",
        message: `Workflow "${target.trim()}" ${BLOCKER_MESSAGES[blocker]}`,
      });
    }
  }
  return warnings;
}
