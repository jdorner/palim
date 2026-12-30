/**
 * What deleting a workflow takes with it, for the question before it happens.
 *
 * @module
 */

import { translateCore } from "../i18nCore";
import { fetchStoredData } from "./workflowVersions";

/** What to tell the user before a deletion. */
export interface DeletionQuestion {
  /** Text of the confirmation, or why the deletion is not possible now. */
  text: string;
  possible: boolean;
}

/**
 * Says what is deleted with a workflow, or that active runs are in the way,
 * for which the server would refuse the deletion.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @returns The text for the user, and whether the deletion is possible
 */
export async function describeWorkflowDeletion(fetcher: typeof fetch, name: string): Promise<DeletionQuestion> {
  const stored = await fetchStoredData(fetcher, name).catch(() => null);
  if (!stored) return { text: translateCore("workflows.deleteConfirmAll", { name }), possible: true };
  const { runs, activeRuns, versions } = stored;
  if (activeRuns > 0) {
    return { text: translateCore("workflows.deleteActiveRuns", { name, count: activeRuns }), possible: false };
  }
  const items: string[] = [];
  if (runs > 0) items.push(translateCore("workflows.deleteRuns", { count: runs }));
  if (versions > 0) items.push(translateCore("workflows.deleteVersions", { count: versions }));
  const question = translateCore("workflows.deleteConfirm", { name });
  if (items.length === 0) return { text: question, possible: true };
  const also = translateCore("workflows.deleteAlso", { items: items.join(", ") });
  return { text: `${question} ${also}`, possible: true };
}
