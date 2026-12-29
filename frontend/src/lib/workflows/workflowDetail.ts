/**
 * Data model for the workflow detail page: the normalized workflow shape,
 * conversion from the API response, and applying live run events.
 */
import type {
  OutputSchemaShorthand,
  PortalTriggerConfig,
  WorkflowApproval,
  WorkflowWebSocketEvent,
} from "$shared/workflows";
import type { OutputSchemas } from "../templates/templateScope";
import { isStaleStepStart, isTerminalRunStatus, settleOpenSteps } from "./runs/workflowRunStatus";
import { nextStepId } from "./workflowDraft";

export interface StepDef {
  /**
   * Stable synthetic node identity for the editor graph, independent of the
   * user-editable slug. Minted client-side on load/add and never persisted.
   */
  id: string;
  slug: string;
  type: string;
  prompt?: string;
  tools?: string[];
  skills?: string[];
  url?: string;
  method?: string;
  body?: string;
  input?: string;
  output?: string;
}

export interface WorkflowWarning {
  stepSlug: string;
  field: string;
  message: string;
  /** A connection whose consumers do not allow the workflow: the consumer to add there. */
  allowConsumer?: { connection: string; consumer: string };
}

/**
 * Formats a warning's location as `<slug>.<field>`, showing the reserved
 * `__trigger__` slug (used for trigger warnings) as `trigger`.
 *
 * @param warning - The warning to locate
 * @returns The display location, e.g. `fetch.url` or `trigger.ref`
 */
export function warningLocation(warning: WorkflowWarning): string {
  const slug = warning.stepSlug === TRIGGER_WARNING_SLUG ? "trigger" : warning.stepSlug;
  return `${slug}.${warning.field}`;
}

/** The reserved step slug of warnings about the trigger. */
export const TRIGGER_WARNING_SLUG = "__trigger__";

/**
 * The `data-field` values a warning's field may be shown under in the detail
 * panel, most specific first: a nested template field such as
 * `headers.Authorization` lives in the form field `headers`.
 *
 * @param field - The warning's dotted field path
 * @returns The path and each of its parents, e.g. `["headers.Authorization", "headers"]`
 */
export function warningFieldCandidates(field: string): string[] {
  const parts = field.split(".").filter((part) => part !== "");
  return parts.map((_, i) => parts.slice(0, parts.length - i).join("."));
}

/**
 * Formats a warning for a node tooltip, where the step is already known:
 * `<field>: <message>`.
 *
 * @param warning - The warning to format
 * @returns The field-prefixed message, e.g. `prompt: Unknown step "x"`
 */
export function warningMessage(warning: WorkflowWarning): string {
  return `${warning.field}: ${warning.message}`;
}

/**
 * Groups warnings by step slug (the trigger's under `__trigger__`).
 *
 * @param warnings - The warnings to group
 * @returns The formatted messages (see {@link warningMessage}) per slug
 */
export function warningsBySlug(warnings: WorkflowWarning[]): Map<string, string[]> {
  const bySlug = new Map<string, string[]>();
  for (const w of warnings) bySlug.set(w.stepSlug, [...(bySlug.get(w.stepSlug) ?? []), warningMessage(w)]);
  return bySlug;
}

export interface WorkflowRunSummary {
  runId: string;
  status: string;
  /** Number of the definition version the run executes; null for runs from before versions were stored. */
  version?: number | null;
  /** Whether the run executes a definition nobody approved, without the workflow's secrets and connections. */
  testRun?: boolean;
  startedAt: number;
  completedAt?: number;
  steps: Array<{ slug: string; status: string; jobId: string }>;
}

export interface WorkflowTrigger {
  type: string;
  ref?: string;
  /** Portal configuration (`type: "portal"` only). */
  portal?: PortalTriggerConfig;
  /** Hand-authored payload shape, when declared. */
  outputSchema?: OutputSchemaShorthand;
}

export interface WorkflowDetail {
  name: string;
  description?: string;
  group?: string;
  trigger: WorkflowTrigger;
  /** How the definition in the file compares with the version the user approved. */
  approval: WorkflowApproval;
  /** Whether the trigger, other workflows, and the portal may start the approved version. */
  autoStart: boolean;
  /** DAG steps normalized to an array with slug + synthetic id (array editor). */
  steps: StepDef[];
  /**
   * DAG edges connecting steps by SYNTHETIC ID (not slug). Converted from the
   * slug-based API representation in `normalizeWorkflow` and back to slugs in
   * `serializeWorkflowDraft`. Id-based edges survive slug edits/collisions.
   */
  edges: Array<{ from: string; to: string; branch?: string }>;
  warnings: WorkflowWarning[];
  outputSchemas?: OutputSchemas;
  /** The account portal-started runs execute as (portal triggers; null when unbound). */
  portalRunAs?: { username: string; usable: boolean } | null;
  /**
   * Whether a manual run asks for a payload first (the trigger declares an
   * `outputSchema`, or a step reads `trigger`); decided by the server.
   */
  asksForPayload?: boolean;
  runs: WorkflowRunSummary[];
}

/**
 * Normalizes a DAG workflow API response (steps map + edges array) into the
 * page's internal shape (steps array with slug + id-based edges array).
 *
 * @param raw - Parsed JSON from `GET /ext/workflows/:name`.
 * @returns The normalized workflow.
 */
export function normalizeWorkflow(raw: Record<string, unknown>): WorkflowDetail {
  const stepsMap = (raw.steps ?? {}) as Record<string, Record<string, unknown>>;
  const stepsArray = Object.entries(stepsMap).map(([slug, s]) => ({ id: nextStepId(), slug, ...s })) as StepDef[];

  // Persisted edges reference steps by slug. Convert them to the internal
  // id-based representation so the editor tracks connections by stable identity
  // (slugs are user-editable and can collide/empty mid-edit). Slugs are unique
  // in a saved definition, so this mapping is unambiguous at load time.
  const slugToId = new Map(stepsArray.map((s) => [s.slug, s.id]));
  const rawEdges = (raw.edges ?? []) as Array<{ from: string; to: string; branch?: string }>;
  const edges = rawEdges
    .map((e) => {
      const from = slugToId.get(e.from);
      const to = slugToId.get(e.to);
      if (from === undefined || to === undefined) return null;
      return e.branch !== undefined ? { from, to, branch: e.branch } : { from, to };
    })
    .filter((e): e is { from: string; to: string; branch?: string } => e !== null);

  return {
    ...(raw as Omit<WorkflowDetail, "steps" | "edges">),
    steps: stepsArray,
    edges,
  };
}

/**
 * Returns `workflow` with `runPatch` merged into run `runId`, optionally also
 * merging `step.patch` into the matching step of that run.
 */
function updateRun(
  workflow: WorkflowDetail,
  runId: string,
  runPatch: Partial<WorkflowRunSummary> | ((run: WorkflowRunSummary) => Partial<WorkflowRunSummary>),
  step?: { slug: string; patch: Partial<WorkflowRunSummary["steps"][number]> },
): WorkflowDetail {
  return {
    ...workflow,
    runs: workflow.runs.map((r) => {
      if (r.runId !== runId) return r;
      const updated = { ...r, ...(typeof runPatch === "function" ? runPatch(r) : runPatch) };
      if (step) {
        updated.steps = updated.steps.map((s) => (s.slug === step.slug ? { ...s, ...step.patch } : s));
      }
      return updated;
    }),
  };
}

/**
 * Run status patch for a step event of a still-active run: a finished run
 * keeps its terminal status even if a late step event arrives.
 */
function activeStatus(status: string): (run: WorkflowRunSummary) => Partial<WorkflowRunSummary> {
  return (run) => (isTerminalRunStatus(run.status) ? {} : { status });
}

/**
 * Applies a live workflow WebSocket event to the page's run list.
 *
 * @param workflow - Current workflow state.
 * @param msg - The incoming event.
 * @param name - Name of the workflow shown on the page (new runs of other
 *   workflows are ignored; other events are matched by run id).
 * @returns The updated workflow, or the same object if the event is irrelevant.
 */
export function applyWorkflowEvent(
  workflow: WorkflowDetail,
  msg: WorkflowWebSocketEvent,
  name: string,
): WorkflowDetail {
  switch (msg.type) {
    case "workflow_started": {
      if (msg.workflowName !== name) return workflow;
      const newRun: WorkflowRunSummary = {
        runId: msg.workflowRunId,
        status: "queued",
        version: msg.version ?? null,
        testRun: msg.testRun === true,
        startedAt: Date.now(),
        steps: msg.steps.map((s) => ({ slug: s.slug, status: "waiting", jobId: s.jobId ?? "" })),
      };
      return { ...workflow, runs: [newRun, ...workflow.runs] };
    }
    case "workflow_step_started": {
      const step = workflow.runs.find((r) => r.runId === msg.workflowRunId)?.steps.find((s) => s.slug === msg.stepSlug);
      if (isStaleStepStart(step, msg.jobId)) return workflow;
      return updateRun(workflow, msg.workflowRunId, activeStatus("running"), {
        slug: msg.stepSlug,
        patch: { status: "active", jobId: msg.jobId },
      });
    }
    case "workflow_step_completed":
      return updateRun(workflow, msg.workflowRunId, {}, { slug: msg.stepSlug, patch: { status: "completed" } });
    case "workflow_step_dead":
      // Not-taken branch (or a step swept when the run failed).
      return updateRun(workflow, msg.workflowRunId, {}, { slug: msg.stepSlug, patch: { status: "dead" } });
    case "workflow_step_waiting":
      return updateRun(workflow, msg.workflowRunId, activeStatus("waiting-signal"), {
        slug: msg.stepSlug,
        patch: { status: "waiting-signal" },
      });
    case "workflow_step_resumed":
      // The run keeps waiting while another step is still paused on a signal.
      return updateRun(
        workflow,
        msg.workflowRunId,
        (run) =>
          isTerminalRunStatus(run.status)
            ? {}
            : {
                status: run.steps.some((s) => s.slug !== msg.stepSlug && s.status === "waiting-signal")
                  ? "waiting-signal"
                  : "running",
              },
        { slug: msg.stepSlug, patch: { status: "completed" } },
      );
    case "workflow_step_failed":
      return updateRun(
        workflow,
        msg.workflowRunId,
        { status: "failed" },
        { slug: msg.stepSlug, patch: { status: "failed" } },
      );
    case "workflow_completed":
      // Settle steps whose completion event was missed.
      return updateRun(workflow, msg.workflowRunId, (run) => ({
        status: "completed",
        completedAt: Date.now(),
        steps: settleOpenSteps(run.steps, "completed"),
      }));
    case "workflow_failed":
      // The failed step itself is marked failed: inline steps and timed-out
      // waits have no job, so no workflow_step_failed event precedes this one.
      return updateRun(workflow, msg.workflowRunId, (run) => ({
        status: "failed",
        completedAt: Date.now(),
        steps: settleOpenSteps(run.steps, "dead", msg.failedStep).map((s) =>
          s.slug === msg.failedStep ? { ...s, status: "failed" } : s,
        ),
      }));
    case "workflow_run_removed":
      // The run was cancelled or cleaned (its record is gone from the run store).
      // Drop it from the list so the "Runs (N)" count and failed-run entries stay
      // in sync without a manual refetch.
      return { ...workflow, runs: workflow.runs.filter((r) => r.runId !== msg.workflowRunId) };
    default:
      return workflow;
  }
}
