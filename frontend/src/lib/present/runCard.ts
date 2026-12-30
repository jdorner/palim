/**
 * Data of the chat's run card: loading a run with its workflow definition, and
 * picking the results the card shows (those of the run's last steps).
 *
 * @module
 */

import { analyzeWorkflowGraph } from "$shared/workflowTopology";
import { responseError } from "../http";
import type { RunDefinition, RunDetail } from "../workflows/runs/runDetail";

/** A run as the card loaded it. */
export interface LoadedRun {
  detail: RunDetail;
  /** The definition the run executes, or `null` when it is unknown. */
  definition: RunDefinition | null;
  /** Step results by slug; `null` when the viewer may not see them. */
  results: Record<string, unknown> | null;
  /** The viewer may not see the results. */
  resultsHidden: boolean;
}

/** Outcome of {@link loadRun}. */
export type LoadRunResult = { kind: "ok"; run: LoadedRun } | { kind: "gone" } | { kind: "error"; error: string };

/**
 * Loads a run with its step results and the definition it executes.
 *
 * Results come with the first request, also for a run still going: a card
 * that waited for the status to ask for them would need a second request.
 *
 * @param fetcher - Fetch function; callers pass `authFetch`
 * @param runId - The run ID
 * @returns The run, `gone` when the API answers 404, or the error
 */
export async function loadRun(fetcher: typeof fetch, runId: string): Promise<LoadRunResult> {
  try {
    const res = await fetcher(`/ext/workflows/runs/${encodeURIComponent(runId)}?include=results`);
    if (res.status === 404) return { kind: "gone" };
    if (!res.ok) return { kind: "error", error: await responseError(res) };
    const raw = (await res.json()) as Omit<RunDetail, "steps"> & {
      steps: Array<RunDetail["steps"][number] & { result?: unknown }>;
      resultsHidden?: boolean;
    };
    const results = Object.fromEntries(raw.steps.filter((s) => "result" in s).map((s) => [s.slug, s.result]));
    return {
      kind: "ok",
      run: {
        detail: { ...raw, steps: raw.steps.map(({ result: _result, ...step }) => step) },
        definition: raw.definition ?? null,
        results: raw.resultsHidden ? null : results,
        resultsHidden: raw.resultsHidden === true,
      },
    };
  } catch (err) {
    return { kind: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Picks the results the card shows: those of the workflow's terminal steps
 * (what the run produced), in graph order. Steps without a result (skipped
 * branches, control flow) are left out.
 *
 * @param definition - The run's workflow
 * @param results - Step results by slug
 * @returns `[slug, result]` pairs
 */
export function finalResults(definition: RunDefinition, results: Record<string, unknown>): Array<[string, unknown]> {
  const { terminals } = analyzeWorkflowGraph(definition.steps, definition.edges);
  return terminals.filter((slug) => Object.hasOwn(results, slug)).map((slug) => [slug, results[slug]]);
}
