/**
 * Links of the built-in chat card types to the pages of their objects, built
 * from the entry's ref (never from a URL the agent wrote).
 *
 * @module
 */

/**
 * The workflow page.
 *
 * @param name - Workflow name
 * @returns The hash route
 */
export function workflowHref(name: string): string {
  return `#/workflows/${encodeURIComponent(name)}`;
}

/**
 * A run's page.
 *
 * @param workflowName - Name of the run's workflow
 * @param runId - Run ID
 * @returns The hash route
 */
export function runHref(workflowName: string, runId: string): string {
  return `${workflowHref(workflowName)}/runs/${encodeURIComponent(runId)}`;
}

/**
 * Splits a `run` card ref, which the backend stores as `<workflow>/<runId>`.
 *
 * @param ref - The ref
 * @returns The run ID, and the workflow name when the ref has one
 */
export function parseRunRef(ref: string): { workflowName?: string; runId: string } {
  const slash = ref.lastIndexOf("/");
  if (slash <= 0) return { runId: ref.slice(slash + 1) };
  return { workflowName: ref.slice(0, slash), runId: ref.slice(slash + 1) };
}
