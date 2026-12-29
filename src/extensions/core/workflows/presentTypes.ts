/**
 * Chat card types of the workflows extension: `workflow` (a definition),
 * `run` (one run) and `run-form` (a form to start a run with a payload). The sandbox program `present` checks and summarizes them
 * here; the chat renders them with the frontend presenters
 * (`frontend/src/components/present/`). See ARCHITECTURE.md, "Chat cards".
 *
 * @module
 */

import { SLUG_PATTERN, type WorkflowLoadError } from "@shared/workflows";
import { Type } from "@sinclair/typebox";
import { registerPresentType } from "@src/present";
import type { DagWorkflowRun } from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import { startStateFacts, type WorkflowStartState } from "./startState";
import { missingWorkflowMessage } from "./workflowFileIndex";

/** What the card types read from the extension. */
export interface WorkflowPresentDeps {
  /** A loaded workflow by name (approved or not; invalid ones are not loaded). */
  getWorkflow: (name: string) => DagWorkflowDefinition | undefined;
  /** Whether a workflow is approved and may start on its own. */
  stateOf: (wf: DagWorkflowDefinition) => WorkflowStartState;
  /** Why a workflow is not loaded, if its file is broken. */
  loadErrorFor: (name: string) => WorkflowLoadError | undefined;
  /** A run by ID. */
  getRun: (runId: string) => DagWorkflowRun | null;
  /**
   * Loads the workflow's file now instead of waiting for the file watcher, so
   * a card shown right after `workflow write` finds it and its summary is
   * current. Only called with a valid workflow name.
   */
  reloadWorkflow?: (name: string) => Promise<void>;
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
 * @param state - Whether it is approved and may start on its own
 * @returns The summary
 */
export function summarizeWorkflow(wf: DagWorkflowDefinition, state: WorkflowStartState): string {
  const steps = Object.keys(wf.steps).length;
  const facts = [
    ...startStateFacts(state),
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

/** Proposal of a `run-form` card: the proposed trigger payload. */
export const RunFormProposal = Type.Record(Type.String(), Type.Unknown(), {
  description: "Proposed payload fields, matching the trigger's outputSchema",
});

/**
 * The payload fields a workflow's trigger declares.
 *
 * @param wf - The workflow
 * @returns The field names, or undefined when the trigger declares none
 */
export function payloadFields(wf: DagWorkflowDefinition): string[] | undefined {
  const schema = wf.trigger.outputSchema;
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return undefined;
  const fields = Object.keys(schema);
  return fields.length > 0 ? fields : undefined;
}

/**
 * Checks a proposed payload against the fields the trigger declares.
 *
 * @param wf - The workflow
 * @param data - The proposed payload
 * @returns An error message for the agent, or undefined when the proposal fits
 */
export function runFormProblem(
  wf: DagWorkflowDefinition,
  data: Record<string, unknown> | undefined,
): string | undefined {
  const fields = payloadFields(wf);
  if (!fields || !data) return undefined;
  const unknown = Object.keys(data).filter((key) => !fields.includes(key));
  return unknown.length > 0
    ? `unknown payload field${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")} for workflow ${wf.name} (fields: ${fields.join(", ")})`
    : undefined;
}

/**
 * Registers the `workflow`, `run` and `run-form` card types.
 *
 * @param deps - Lookups into the extension's workflows and runs
 * @returns A function that unregisters the types again
 * @throws {Error} If a type of the same name is already registered
 */
export function registerWorkflowPresentTypes(deps: WorkflowPresentDeps): () => void {
  const slugRe = new RegExp(SLUG_PATTERN);
  /** Loads the workflow fresh from disk, if its name could be a file name. */
  const reload = async (name: string) => {
    if (slugRe.test(name)) await deps.reloadWorkflow?.(name);
  };
  const offWorkflow = registerPresentType("workflow", {
    description:
      "A workflow: its graph, warnings and last run; the user can approve it, turn on its automatic starts, and run it.",
    refHint: "<workflow-name>",
    validate: async (ref) => {
      await reload(ref);
      return deps.getWorkflow(ref) ? undefined : missingWorkflowMessage(ref, deps.loadErrorFor(ref));
    },
    summarize: (ref) => {
      const wf = deps.getWorkflow(ref);
      return wf ? summarizeWorkflow(wf, deps.stateOf(wf)) : `Workflow ${ref}`;
    },
    notes: {
      approve: "The user approved workflow {ref}.",
      activate: "The user approved workflow {ref} and turned on its automatic starts.",
      discard: "The user discarded the change to workflow {ref}; its file is the approved version again.",
      run: "The user started a run of workflow {ref}.",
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
    notes: {
      signal: "The user answered a waiting step of workflow run {ref}.",
      "cancel-task": "The user cancelled the human task of workflow run {ref}.",
      cancel: "The user cancelled workflow run {ref}.",
      rerun: "The user ran workflow run {ref} again (as a new run).",
    },
    canonicalRef: (ref) => {
      const run = deps.getRun(runIdOfRef(ref));
      return run ? `${run.workflowName}/${run.id}` : ref;
    },
  });
  const offRunForm = registerPresentType("run-form", {
    description:
      "A form to start a workflow with a payload, built from its trigger's outputSchema. Pass the proposed values " +
      '(--data \'{"field":"value"}\'; never secrets): the user checks them and starts the run in the card.',
    refHint: "<workflow-name>",
    dataSchema: RunFormProposal,
    validate: async (ref, data) => {
      await reload(ref);
      const wf = deps.getWorkflow(ref);
      return wf ? runFormProblem(wf, data) : missingWorkflowMessage(ref, deps.loadErrorFor(ref));
    },
    summarize: (ref, data) => {
      const proposed = Object.keys(data ?? {});
      const values = proposed.length > 0 ? ` with proposed ${proposed.join(", ")}` : "";
      return `Run form for workflow ${ref}${values}: the user checks the payload and starts the run in the card`;
    },
    notes: { run: "The user started a run of workflow {ref} from the run form." },
  });
  return () => {
    offWorkflow();
    offRun();
    offRunForm();
  };
}
