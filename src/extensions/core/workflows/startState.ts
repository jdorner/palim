/**
 * Words for whether a workflow starts on its own, shared by the chat cards and
 * the sandbox program `workflow`.
 *
 * @module
 */

import type { WorkflowApproval } from "@shared/workflows";

/** Whether a workflow is approved and may start on its own. */
export interface WorkflowStartState {
  approval: WorkflowApproval["state"];
  autoStart: boolean;
}

/**
 * Names what keeps a workflow, or the change to it, from starting on its own.
 *
 * @param state - Whether it is approved and may start on its own
 * @returns The facts; empty when the file is approved and automatic starts are on
 */
export function startStateFacts({ approval, autoStart }: WorkflowStartState): string[] {
  if (approval === "none") return ["not approved"];
  return [...(approval === "pending" ? ["change not approved"] : []), ...(autoStart ? [] : ["automatic starts off"])];
}
