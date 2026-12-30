/**
 * Reads the stored versions of a workflow from the server.
 *
 * @module
 */

import type {
  StoredWorkflowData,
  WorkflowVersionDetail,
  WorkflowVersionSummary,
  WorkflowWithoutFile,
} from "$shared/workflows";
import { responseError } from "../http";
import type { WorkflowRunSummary } from "./workflowDetail";
import type { ComparableDefinition } from "./workflowDiff";

/** A version by its number, or the definition in the workflow file. */
export type VersionRef = number | "file";

/** A definition to compare, and its hash. */
export type LoadedVersion = Omit<WorkflowVersionDetail, "definition"> & { definition: ComparableDefinition };

async function read<T>(fetcher: typeof fetch, path: string): Promise<T> {
  const res = await fetcher(`/ext/workflows/${path}`);
  if (!res.ok) throw new Error(await responseError(res));
  return (await res.json()) as T;
}

/**
 * Lists the stored versions of a workflow.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @returns The versions, newest first
 * @throws {Error} With the server's reason
 */
export function fetchVersions(fetcher: typeof fetch, name: string): Promise<WorkflowVersionSummary[]> {
  return read(fetcher, `${encodeURIComponent(name)}/versions`);
}

/**
 * Reads the definition of one version.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @param ref - The version number, or `file`
 * @returns The definition and its hash
 * @throws {Error} With the server's reason
 */
export function fetchVersion(fetcher: typeof fetch, name: string, ref: VersionRef): Promise<LoadedVersion> {
  return read(fetcher, `${encodeURIComponent(name)}/versions/${ref}`);
}

/**
 * Lists the workflows whose file is gone or invalid, but of which something is left.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @returns The workflows with what can be restored
 * @throws {Error} With the server's reason
 */
export function fetchWithoutFile(fetcher: typeof fetch): Promise<WorkflowWithoutFile[]> {
  return read(fetcher, "meta/without-file");
}

/**
 * Lists the newest runs of a workflow, also when its file is gone.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @returns The runs, newest first
 * @throws {Error} With the server's reason
 */
export function fetchRuns(fetcher: typeof fetch, name: string): Promise<WorkflowRunSummary[]> {
  return read(fetcher, `${encodeURIComponent(name)}/runs`);
}

/**
 * Counts what is stored for a workflow besides its file.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param name - Workflow name
 * @returns The number of runs and versions
 * @throws {Error} With the server's reason
 */
export function fetchStoredData(fetcher: typeof fetch, name: string): Promise<StoredWorkflowData> {
  return read(fetcher, `${encodeURIComponent(name)}/stored`);
}
