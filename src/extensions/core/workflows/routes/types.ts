/**
 * Dependencies shared by the workflow route modules.
 *
 * @module
 */

import type { ExtensionContext, Logger } from "@ext/types";
import type { DagWorkflowDefinition } from "../schemas";
import type { StartSelection } from "../startSelection";
import type { TriggerRefLookup } from "../triggerRefs";
import type { WorkflowAnalysis } from "../workflowAnalysis";
import type { WorkflowFileIndex } from "../workflowFileIndex";
import type { WorkflowRuns } from "../workflowRuns";

/** Why a workflow without an approved version is not started. */
export const NOT_APPROVED_ERROR =
  "This workflow has no approved version. Someone with the permission workflows:manage has to approve it first.";

/** Why a workflow is not deleted while it has runs that still do something. */
export const ACTIVE_RUNS_ERROR = "This workflow still has active runs. Cancel them first, then delete the workflow.";

/** Permission to approve workflows, and so to run what nobody approved (test runs). */
export const TEST_RUN_PERMISSION = "workflows:manage";

/** State and services of a workflows extension instance that its routes use. */
export interface WorkflowRouteDeps {
  ctx: ExtensionContext;
  logger: Logger;
  /** Loaded workflow definitions, keyed by name. */
  store: Map<string, DagWorkflowDefinition>;
  /** Picks the definition a start by hand executes. */
  selection: Pick<StartSelection, "forManualStart">;
  /** Why workflow files are not loaded, to explain a missing workflow. */
  loadErrors: Pick<WorkflowFileIndex, "loadErrors" | "loadErrorFor">;
  /** Directory holding the workflow JSON5 files. */
  workflowsDir: string;
  /** The run lifecycle (start, describe, remove, signal delivery deps). */
  runs: WorkflowRuns;
  /** Whether the human task service is configured (`humanTask` steps available). */
  hitlEnabled: boolean;
  /**
   * Schedules a debounced reload of one workflow file from disk (the file
   * watcher usually reports the same write; the duplicate is merged).
   */
  scheduleReload: (filename: string) => void;
  /** Resolves output schemas and advisory warnings of a definition. */
  analyzeWorkflow: (def: DagWorkflowDefinition, triggerRefs: TriggerRefLookup) => Promise<WorkflowAnalysis>;
}
