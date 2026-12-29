/**
 * A workflow run as the run page and the chat's run card show it, and how a
 * live workflow WebSocket event changes it. Pure, so every view of a run
 * (the run page through `workflowStore`, any number of chat cards) applies
 * events the same way.
 *
 * @module
 */

import type { WebSocketMessage } from "$shared/websocket";
import type { ControlFlowEvaluation } from "$shared/workflows";
import { isStaleStepStart, isTerminalRunStatus, settleOpenSteps } from "./workflowRunStatus";

/** A single step within a workflow run. */
export interface RunStep {
  slug: string;
  type: string;
  status: "waiting" | "pending" | "active" | "completed" | "failed" | "waiting-signal" | "dead";
  jobId: string;
  /** Signal event name (populated when status is waiting-signal). */
  waitEvent?: string;
  /** JSON Schema for signal payload validation (populated when status is waiting-signal). */
  waitInputSchema?: Record<string, unknown> | null;
  /** How a control-flow node (if/case) decided; these nodes have no job and no logs. */
  evaluation?: ControlFlowEvaluation;
  /** Failure reason of a step that failed without a job (e.g. a case with no matching path). */
  error?: string;
}

/** Steps and edges of a workflow definition as the API sends them (slug-keyed steps, slug edges). */
export interface RunDefinition {
  steps: Record<string, { type?: string; [key: string]: unknown }>;
  edges: Array<{ from: string; to: string; branch?: string }>;
}

/** Workflow run detail (`GET /ext/workflows/runs/:runId`). */
export interface RunDetail {
  runId: string;
  workflowName: string;
  status: string;
  /** Why the run failed (failed runs only). */
  failureReason?: string;
  trigger?: { type: string; ref?: string } | null;
  /** Number of the definition version the run executes; null for runs from before versions were stored. */
  version?: number | null;
  /** Whether the run executes a definition nobody approved, without the workflow's secrets and connections. */
  testRun?: boolean;
  /** The definition the run executes, which may differ from the workflow's current one; null when unknown. */
  definition?: RunDefinition | null;
  steps: RunStep[];
  /** Branch choices made by control flow nodes (if/case). Keyed by CF step slug. */
  chosenBranches?: Record<string, string>;
}

/** A run together with the branches its control-flow nodes chose. */
export interface RunState {
  run: RunDetail;
  /** Branch chosen per control-flow step slug (e.g. "then", "else", a path key). */
  chosenBranches: Record<string, string>;
}

/**
 * Applies a workflow WebSocket event to a run. Events of other runs and
 * unrelated events leave it unchanged.
 *
 * @param state - The run and its chosen branches
 * @param message - The incoming event
 * @returns The updated state, or `state` itself when the event does not concern the run
 */
export function applyRunEvent(state: RunState, message: WebSocketMessage): RunState {
  let { run, chosenBranches } = state;
  switch (message.type) {
    case "workflow_step_started":
      if (message.workflowRunId === run.runId) {
        const current = run.steps.find((s) => s.slug === message.stepSlug);
        if (isStaleStepStart(current, message.jobId)) break;
        const existsStarted = current !== undefined;
        run = {
          ...run,
          status: isTerminalRunStatus(run.status) ? run.status : "running",
          steps: existsStarted
            ? run.steps.map((s) =>
                s.slug === message.stepSlug ? { ...s, status: "active" as const, jobId: message.jobId } : s,
              )
            : [
                ...run.steps,
                {
                  slug: message.stepSlug,
                  type: "",
                  status: "active" as const,
                  jobId: message.jobId,
                },
              ],
        };
      }
      break;

    case "workflow_step_completed":
      if (message.workflowRunId === run.runId) {
        // Track which branch was chosen for control flow nodes
        if (message.chosenBranch) {
          chosenBranches = { ...chosenBranches, [message.stepSlug]: message.chosenBranch };
        }
        const existsCompleted = run.steps.some((s) => s.slug === message.stepSlug);
        const evaluation = message.evaluation;
        run = {
          ...run,
          steps: existsCompleted
            ? run.steps.map((s) =>
                s.slug === message.stepSlug ? { ...s, status: "completed" as const, evaluation } : s,
              )
            : [
                ...run.steps,
                {
                  slug: message.stepSlug,
                  type: "",
                  status: "completed" as const,
                  // Control-flow nodes report the run ID here, which is not a job.
                  jobId: evaluation ? "" : message.jobId,
                  evaluation,
                },
              ],
        };
      }
      break;

    case "workflow_step_dead":
      if (message.workflowRunId === run.runId) {
        const existsDead = run.steps.some((s) => s.slug === message.stepSlug);
        run = {
          ...run,
          steps: existsDead
            ? run.steps.map((s) => (s.slug === message.stepSlug ? { ...s, status: "dead" as const } : s))
            : [
                ...run.steps,
                {
                  slug: message.stepSlug,
                  type: "",
                  status: "dead" as const,
                  jobId: "",
                },
              ],
        };
      }
      break;

    case "workflow_step_waiting":
      if (message.workflowRunId === run.runId) {
        const waitSchema = message.inputSchema ?? null;
        const exists = run.steps.some((s) => s.slug === message.stepSlug);
        run = {
          ...run,
          status: isTerminalRunStatus(run.status) ? run.status : "waiting-signal",
          steps: exists
            ? run.steps.map((s) =>
                s.slug === message.stepSlug
                  ? { ...s, status: "waiting-signal" as const, waitEvent: message.event, waitInputSchema: waitSchema }
                  : s,
              )
            : [
                ...run.steps,
                {
                  slug: message.stepSlug,
                  type: "waitFor",
                  status: "waiting-signal" as const,
                  jobId: "",
                  waitEvent: message.event,
                  waitInputSchema: waitSchema,
                },
              ],
        };
      }
      break;

    case "workflow_step_resumed":
      if (message.workflowRunId === run.runId) {
        // Signal was received — the waitFor step is now complete. The run
        // keeps waiting while another step is still paused on a signal.
        const steps = run.steps.map((s) => (s.slug === message.stepSlug ? { ...s, status: "completed" as const } : s));
        const stillWaiting = steps.some((s) => s.status === "waiting-signal");
        run = {
          ...run,
          status: isTerminalRunStatus(run.status) ? run.status : stillWaiting ? "waiting-signal" : "running",
          steps,
        };
      }
      break;

    case "workflow_step_failed":
      if (message.workflowRunId === run.runId) {
        run = {
          ...run,
          steps: run.steps.map((s) => (s.slug === message.stepSlug ? { ...s, status: "failed" as const } : s)),
          status: "failed",
        };
      }
      break;

    case "workflow_completed":
      if (message.workflowRunId === run.runId) {
        // Settle steps whose completion event was missed.
        run = { ...run, status: "completed", steps: settleOpenSteps(run.steps, "completed") };
      }
      break;

    case "workflow_failed":
      if (message.workflowRunId === run.runId) {
        // A step that failed inline (no job, so no workflow_step_failed event)
        // carries the run's failure reason as its error.
        const failed = run.steps.find((s) => s.slug === message.failedStep);
        const inline = !failed?.jobId;
        const failedStep = {
          slug: message.failedStep,
          type: failed?.type ?? "",
          jobId: failed?.jobId ?? "",
          ...failed,
          status: "failed" as const,
          ...(inline ? { error: message.error } : {}),
        };
        const steps = failed
          ? run.steps.map((s) => (s.slug === message.failedStep ? failedStep : s))
          : [...run.steps, failedStep];
        run = {
          ...run,
          status: "failed",
          // The backend sweeps the remaining open steps dead; settle any whose event was missed.
          steps: settleOpenSteps(steps, "dead", message.failedStep),
        };
      }
      break;
  }
  return run === state.run && chosenBranches === state.chosenBranches ? state : { run, chosenBranches };
}
