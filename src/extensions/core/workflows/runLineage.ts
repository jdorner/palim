/**
 * Run lineage: which run's step is currently executing, so a run started from
 * within it (a `start-workflow` step, `ctx.workflows.dispatch`, a trigger an
 * extension fires from a step) is counted as its child. The dispatch depth is
 * capped so a workflow that starts itself, directly or through others, cannot
 * spawn an unbounded chain of runs.
 *
 * @module
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Deepest allowed dispatch depth: a run may be started from a chain of at most this many runs. */
export const MAX_DISPATCH_DEPTH = 10;

/** The run whose step is executing in the current async scope. */
const currentRun = new AsyncLocalStorage<{ runId: string; dispatchDepth: number }>();

/**
 * Runs `fn` as part of a run's step, so runs started inside it count as that run's children.
 *
 * @param runId - The executing run
 * @param dispatchDepth - The executing run's own dispatch depth
 * @param fn - The step's work
 * @returns The function's return value
 */
export function runInRunScope<T>(runId: string, dispatchDepth: number, fn: () => T): T {
  return currentRun.run({ runId, dispatchDepth }, fn);
}

/** Thrown when starting a run would exceed {@link MAX_DISPATCH_DEPTH}. */
export class DispatchDepthError extends Error {
  /**
   * @param workflowName - The workflow that was to be started
   * @param parentRunId - The run it was started from
   */
  constructor(workflowName: string, parentRunId: string) {
    super(
      `Refusing to start workflow "${workflowName}" from run ${parentRunId}: more than ${MAX_DISPATCH_DEPTH} runs deep. ` +
        "A workflow probably starts itself, directly or through other workflows.",
    );
    this.name = "DispatchDepthError";
  }
}

/**
 * The dispatch depth of a run started now: one more than the executing run's,
 * or 0 when no run's step is executing (manual start, route, timer).
 *
 * @param workflowName - The workflow to be started, for the error message
 * @returns The new run's dispatch depth
 * @throws DispatchDepthError when the depth would exceed {@link MAX_DISPATCH_DEPTH}
 */
export function childDispatchDepth(workflowName: string): number {
  const parent = currentRun.getStore();
  if (!parent) return 0;
  const depth = parent.dispatchDepth + 1;
  if (depth > MAX_DISPATCH_DEPTH) throw new DispatchDepthError(workflowName, parent.runId);
  return depth;
}
