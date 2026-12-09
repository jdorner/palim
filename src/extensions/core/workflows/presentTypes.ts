/**
 * Chat card types of the workflows extension: `workflow` (a definition) and
 * `run` (one run). The sandbox program `present` checks and summarizes them
 * here; the chat renders them with the frontend presenters
 * (`frontend/src/components/present/`). See ARCHITECTURE.md, "Chat cards".
 *
 * @module
 */

import type { WorkflowLoadError } from "@shared/workflows";
import { registerPresentType } from "@src/present";
import type { DagWorkflowRun } from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import { missingWorkflowMessage } from "./workflowFileIndex";

/** What the card types read from the extension. */
export interface WorkflowPresentDeps {
  /** A loaded workflow by name (drafts included; disabled and invalid ones are not loaded). */
  getWorkflow: (name: string) => DagWorkflowDefinition | undefined;
  /** Why a workflow is not loaded, if its file is broken. */
  loadErrorFor: (name: string) => WorkflowLoadError | undefined;
  /** A run by ID. */
  getRun: (runId: string) => DagWorkflowRun | null;
}

/** Longest failure reason quoted in a run's summary. */
const FAILURE_REASON_MAX = 200;

/**
 * Reads the run ID of a `run` ref: `<runId>` as the agent gives it, or the
 * stored `<workflow>/<runId>`.
 *
 * @param ref - The ref
 * @returns The run ID
 */
export function runIdOfRef(ref: string): string {
  return ref.slice(ref.lastIndexOf("/") + 1);
}

/**
 * Describes a workflow in one line: name, state, trigger, step count, description.
 *
 * @param wf - The workflow
 * @returns The summary
 */
export function summarizeWorkflow(wf: DagWorkflowDefinition): string {
  const steps = Object.keys(wf.steps).length;
  const facts = [
    ...(wf.draft ? ["draft"] : []),
    `${wf.trigger.type} trigger${wf.trigger.ref ? ` "${wf.trigger.ref}"` : ""}`,
    `${steps} step${steps === 1 ? "" : "s"}`,
  ];
  const description = wf.description?.trim();
  return `Workflow ${wf.name} (${facts.join(", ")})${description ? `: ${description}` : ""}`;
}

/**
 * Describes a run in one line: short ID, workflow, status and, for a failed
 * run, why.
 *
 * @param run - The run
 * @returns The summary
 */
export function summarizeRun(run: DagWorkflowRun): string {
  const base = `Run ${run.id.slice(0, 8)} of workflow ${run.workflowName}: ${run.status}`;
  if (run.status !== "failed" || !run.failureReason) return base;
  const reason = run.failureReason.replace(/\s+/g, " ").trim();
  return `${base} (${reason.length > FAILURE_REASON_MAX ? `${reason.slice(0, FAILURE_REASON_MAX)}…` : reason})`;
}

/**
 * Registers the `workflow` and `run` card types.
 *
 * @param deps - Lookups into the extension's workflows and runs
 * @returns A function that unregisters both types
 * @throws {Error} If a type of the same name is already registered
 */
export function registerWorkflowPresentTypes(deps: WorkflowPresentDeps): () => void {
  const offWorkflow = registerPresentType("workflow", {
    description: "A workflow: its graph, warnings and last run; the user can activate a draft and run it.",
    refHint: "<workflow-name>",
    validate: (ref) => (deps.getWorkflow(ref) ? undefined : missingWorkflowMessage(ref, deps.loadErrorFor(ref))),
    summarize: (ref) => {
      const wf = deps.getWorkflow(ref);
      return wf ? summarizeWorkflow(wf) : `Workflow ${ref}`;
    },
  });
  const offRun = registerPresentType("run", {
    description: "A workflow run with live status and results; the user can answer a waiting step, cancel or rerun.",
    refHint: "<run-id>",
    validate: (ref) => (deps.getRun(runIdOfRef(ref)) ? undefined : `Workflow run not found: ${ref}`),
    summarize: (ref) => {
      const run = deps.getRun(runIdOfRef(ref));
      return run ? summarizeRun(run) : `Run ${ref}`;
    },
    canonicalRef: (ref) => {
      const run = deps.getRun(runIdOfRef(ref));
      return run ? `${run.workflowName}/${run.id}` : ref;
    },
  });
  return () => {
    offWorkflow();
    offRun();
  };
}
