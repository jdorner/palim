/**
 * A one-time request from another page (the run page) to open a workflow in
 * edit mode with one step or the trigger selected. It is handed over in memory
 * rather than in the URL or the history state, so going back to the workflow
 * page later, or reloading it, does not enter edit mode again.
 *
 * @module
 */

/** What the editor selects: a step by slug, or the trigger. */
export type EditTarget = { kind: "step"; slug: string } | { kind: "trigger" };

let pending: { workflow: string; target: EditTarget } | null = null;

/**
 * Records that the next load of a workflow's page should open the editor on a
 * step or the trigger. Replaces an earlier request.
 *
 * @param workflow - Name of the workflow to edit
 * @param target - The step or trigger to select
 */
export function requestEdit(workflow: string, target: EditTarget): void {
  pending = { workflow, target };
}

/**
 * Takes the pending request when it is for this workflow. Any pending request
 * is cleared, so one for another workflow cannot fire on a later visit.
 *
 * @param workflow - Name of the workflow whose page is loading
 * @returns The step or trigger to select in the editor, or null
 */
export function takeEditRequest(workflow: string): EditTarget | null {
  const request = pending;
  pending = null;
  return request && request.workflow === workflow ? request.target : null;
}
