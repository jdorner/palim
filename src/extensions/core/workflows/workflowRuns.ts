/**
 * Owner of the workflow run lifecycle.
 *
 * A run's state lives in seven places: the steps queue (its jobs), the run
 * store, the signal store, the in-memory signal timers, open human tasks,
 * the webhook call it may answer, and the portal submission that started it.
 * {@link createWorkflowRuns} is the only code that touches all of them
 * together: it starts, re-runs, and cancels runs, describes them, tears them down, and
 * feeds queue events into the coordinator. Routes and the host's queue
 * monitor ask it instead of assembling a run from its parts.
 *
 * @module
 */

import type { DomainEvent, HitlApi, HitlTaskRecord, Logger, ManagedQueuePort, PortalApi } from "@ext/types";
import { cancelReason, isCancelReason } from "@shared/jobs";
import {
  type HumanTaskEventKind,
  type HumanTaskStatus,
  isNotificationEvent,
  WORKFLOW_TASK_SOURCE,
} from "@shared/portal";
import type { ControlFlowEvaluation, WorkflowWebSocketEvent } from "@shared/workflows";
import type { TemplateVariableResolver } from "@src/variables";
import type { FlowProducer } from "bunqueue/client";
import { describeControlFlowStep } from "./controlFlowEvaluation";
import {
  cancelRun,
  type DagCoordinatorDeps,
  handleDagStepCompletion,
  handleDagStepFailure,
  signalTimeoutDeps,
  startRun,
} from "./dagCoordinator";
import type { DagStepJobData, SessionFactory } from "./dagEngine";
import * as dagRunStore from "./dagRunStore";
import { cancelRunTasks, installHumanTaskSource } from "./humanTaskSource";
import { childDispatchDepth } from "./runLineage";
import type { DagWorkflowDefinition } from "./schemas";
import * as signalStore from "./signalStore";
import * as signalTimers from "./signalTimers";
import type { StartSelection } from "./startSelection";
import { buildStepJobIdMap, runJobs, stepData } from "./stepJobs";
import { definitionOfRun, deleteUnusedVersions, versionNumberOfRun } from "./versionStore";
import * as webhookCalls from "./webhookCalls";

/** The queue operations the run lifecycle needs from the steps queue. */
export type StepsQueue = Pick<
  ManagedQueuePort<DagStepJobData>,
  "getAllJobs" | "cancelJob" | "removeJobs" | "getJobLogs" | "appendJobLog" | "onEvent"
>;

/** Job states in which a step job will still be processed (and report back through a queue event). */
const LIVE_JOB_STATES: ReadonlySet<string> = new Set([
  "waiting",
  "prioritized",
  "waiting-children",
  "delayed",
  "active",
]);

/** Why fail-fast cancels a failed run's other in-flight step jobs. */
const RUN_FAILED_CANCEL_REASON = cancelReason({ cause: "the workflow run failed" });

/** Messages the run lifecycle broadcasts to connected clients. */
export type WorkflowRunsMessage = WorkflowWebSocketEvent | { type: "job_removed"; jobId: string };

/** Dependencies of {@link createWorkflowRuns}. */
export interface WorkflowRunsDeps {
  /** The steps queue; only this module reads or changes its jobs. */
  stepsQueue: StepsQueue;
  /** Dispatches step jobs. */
  flowProducer: FlowProducer;
  /** Creates per-step sessions. */
  sessionFactory: SessionFactory;
  log: Logger;
  /** Broadcasts a message to connected clients. */
  broadcast: (message: WorkflowRunsMessage) => void;
  /** Emits a domain event for other extensions (e.g. `workflow:step_failed`). */
  emitEvent: (event: DomainEvent) => void;
  /** Looks up the current definition of a workflow by name. */
  getWorkflowDefinition: (name: string) => DagWorkflowDefinition | undefined;
  /** Picks the definition a rerun executes. */
  selectManualStart: StartSelection["forManualStart"];
  /** Human task service (absent when HITL is not configured). */
  hitl: HitlApi | undefined;
  /** Global variables for the templates of steps without a job. */
  variables?: TemplateVariableResolver;
  /** The portal, which shows people the runs they started there (absent when it is disabled). */
  portal?: Pick<PortalApi, "runChanged" | "forgetRuns">;
}

/** A started run. */
export interface StartedRun {
  workflowRunId: string;
  jobIds: string[];
}

/** Outcome of {@link WorkflowRuns.rerun}. */
export type RerunResult =
  | ({ ok: true } & StartedRun)
  | { ok: false; reason: "run_not_found" | "not_finished" | "workflow_not_found" | "not_approved" };

/** Outcome of {@link WorkflowRuns.cancel}. */
export type CancelRunResult = { ok: true } | { ok: false; reason: "run_not_found" | "not_active" };

/** Outcome of {@link WorkflowRuns.remove}. */
export type RemoveRunResult =
  | { ok: true; removed: string[]; total: number }
  | { ok: false; reason: "run_not_found" | "not_finished" | "jobs_live" };

/** An entry of a human task's history, as the run page shows it. */
export interface RunHumanTaskEvent {
  /** Timestamp (epoch ms). */
  at: number;
  kind: HumanTaskEventKind;
  /** Display name of who did it (null for Palim itself and for deleted users). */
  actor: string | null;
  /** Label of the chosen answer (`completed` only). */
  outcome?: string;
  /** Why the task was cancelled, if a reason is known. */
  reason?: string;
  /** Usernames the entry is about (notification entries only). */
  users?: string[];
  /** Why they could not be notified (`notify_failed` only). */
  error?: string;
}

/** The human task of a `humanTask` step; in a loop, that of the latest pass. */
export interface RunHumanTask {
  id: string;
  title: string;
  status: HumanTaskStatus;
  priority: string;
  dueAt: number | null;
  createdAt: number;
  /** Assigned usernames and role names. */
  assignees: { users: string[]; roles: string[] };
  /** Whether any assignee can answer right now; if not, only people with `hitl:manage` can. False once it ended. */
  answerable: boolean;
  /**
   * What happened to the task, oldest first. Comment and form data are left
   * out: they belong to the step result, which not everybody may see.
   */
  history: RunHumanTaskEvent[];
}

/** One step of a {@link RunDescription}. */
export interface RunStepDescription {
  slug: string;
  type: string;
  status: string;
  /** Queue job that ran the step, or `""` for steps without a job (control flow, dead branches). */
  jobId: string;
  waitEvent?: string;
  waitInputSchema?: Record<string, unknown> | null;
  waitSignalId?: string;
  waitScope?: signalStore.SignalScope;
  waitCorrelationKey?: string | null;
  humanTask?: RunHumanTask;
  evaluation?: ControlFlowEvaluation;
  error?: string;
  result?: unknown;
}

/** Who asks for a run's step results (see {@link WorkflowRuns.describe}). */
export interface ResultsViewer {
  /** The asking user's id, `undefined` when unauthenticated. */
  userId: string | undefined;
  /** Whether the asking user is an admin. */
  isAdmin: boolean;
}

/** A run as the run page shows it. */
export interface RunDescription {
  runId: string;
  workflowName: string;
  status: dagRunStore.DagRunStatus;
  failureReason?: string;
  trigger: DagWorkflowDefinition["trigger"] | null;
  /** Number of the definition version the run executes (null for runs from before versions were stored). */
  version: number | null;
  /** Whether nobody approved the definition when the run started. */
  testRun: boolean;
  /** Steps and edges of the definition the run executes, which may differ from the current one (null when unknown). */
  definition: Pick<DagWorkflowDefinition, "steps" | "edges"> | null;
  /** The payload the run was started with (`null` for none); only with step results. */
  triggerPayload?: unknown;
  /** Set when results were asked for but the asker may not see them. */
  resultsHidden?: true;
  /** Branch chosen by each decided control-flow node. */
  chosenBranches: Record<string, string>;
  steps: RunStepDescription[];
}

/** Per-step execution logs of a run. */
export interface RunStepLogs {
  runId: string;
  steps: {
    slug: string;
    type: string;
    status: string;
    logs: Awaited<ReturnType<StepsQueue["getJobLogs"]>>["logs"];
    count: number;
  }[];
}

/** How a clean of the queue treats one workflow step job (see the host's queue cleaner). */
export type RunCleanDecision = "keep" | "remove" | "default";

/** The run lifecycle of one workflows extension instance. */
export interface WorkflowRuns {
  /**
   * Starts a run (announces `workflow_started` and activates every root step).
   * Started from within a run's step, it counts as that run's child (see `runLineage.ts`).
   *
   * @param wf - The workflow definition
   * @param payload - The trigger payload (`undefined` is stored as `null`)
   * @param initiatorUserId - The person who starts the run, if any (they may see its results)
   * @param opts - `runId`: the new run's ID, when the caller needs to know it before the run starts;
   *   `testRun`: the definition is not approved, so the run gets no secrets or connections of the workflow
   * @returns The run ID and the IDs of the enqueued root jobs
   * @throws DispatchDepthError when the chain of runs it is started from is too deep
   */
  start(
    wf: DagWorkflowDefinition,
    payload: unknown,
    initiatorUserId?: string,
    opts?: { runId?: string; testRun?: boolean },
  ): Promise<StartedRun>;
  /**
   * Starts a fresh run of a finished (completed or failed) run's workflow with
   * the same trigger payload, in the version a start by hand uses now: the
   * approved one, or the file again for a test run. The original run stays unchanged.
   *
   * @param runId - The finished run
   * @param initiatorUserId - The user starting the new run
   * @param mayTest - Whether the user may start test runs
   * @returns The new run, or why it could not be started
   */
  rerun(runId: string, initiatorUserId: string | undefined, mayTest: boolean): Promise<RerunResult>;
  /**
   * Describes a run with per-step status, job IDs, waits, and control-flow decisions.
   *
   * @param runId - The run
   * @param opts - `resultsFor`: the user asking for the persisted step results and the
   *   trigger payload. They get them when they started the run or are an admin
   *   (results can hold resolved secrets, so nobody else does, and of a run without
   *   a recorded starter only admins do); anyone else gets `resultsHidden`.
   * @returns The description, or null when the run does not exist
   */
  describe(runId: string, opts?: { resultsFor?: ResultsViewer }): Promise<RunDescription | null>;
  /**
   * Reads the execution logs of a run's steps in run order. Steps that ran as
   * jobs carry their job logs; steps the coordinator handled inline (human
   * tasks, signal waits, control flow, dead branches) carry their run-record
   * status and, when known, a synthesized line with their error or decision.
   *
   * @param runId - The run
   * @returns The logs, or null when neither the run record nor any job exists
   */
  stepLogs(runId: string): Promise<RunStepLogs | null>;
  /**
   * Cancels an active run (running or waiting on a signal). The kernel fails
   * it as a whole with "Cancelled by <user>" and sweeps its open steps to
   * dead; fail-fast cancels its in-flight step jobs (they end failed with the
   * same reason), and its waits, signal timers, and open human tasks are
   * withdrawn like those of any failed run. The run and its jobs stay; delete
   * them with {@link remove}.
   *
   * @param runId - The run
   * @param cancelledBy - Username of the user cancelling the run, if known
   * @returns `ok`, or why the run could not be cancelled
   */
  cancel(runId: string, cancelledBy?: string): Promise<CancelRunResult>;
  /**
   * Deletes a finished run (completed or failed): removes all its jobs with
   * their logs from the queue, then releases its other resources (see
   * {@link forget}). An active run must be cancelled first. A job of the run
   * that is still queued or running (a cancelled step that has not stopped
   * yet, or a job whose run record is gone) also blocks the deletion.
   *
   * @param runId - The run
   * @returns Removed job IDs and the run's job count, or why nothing was removed
   */
  remove(runId: string): Promise<RemoveRunResult>;
  /**
   * Whether a workflow has a run that {@link remove} would refuse: an active
   * one, or one with a job that is still queued or running.
   *
   * @param workflowName - The workflow
   * @returns True when its runs cannot all be deleted now
   */
  hasLiveRuns(workflowName: string): Promise<boolean>;
  /**
   * Deletes all runs of a workflow, like {@link remove} does for one. Deletes
   * nothing while one of them is live (see {@link hasLiveRuns}).
   *
   * @param workflowName - The workflow
   * @returns Whether the runs were deleted, and how many
   */
  removeAllOf(workflowName: string): Promise<{ ok: true; removed: number } | { ok: false }>;
  /**
   * Releases everything a run holds outside the queue: signal timers, open
   * human tasks, signal records, its webhook call, its portal submission, the run record, and definition versions no other run uses, then announces
   * `workflow_run_removed`. For runs whose jobs were already removed
   * elsewhere (the queue monitor's clean).
   *
   * @param runs - Run IDs mapped to their workflow name (used in the broadcast when the run record is gone)
   */
  forget(runs: ReadonlyMap<string, string | undefined>): void;
  /**
   * Decides how a step job of a run takes part in a queue clean. A run's
   * steps are cleaned together when the run's status matches the clean type,
   * because a step's own queue state does not reflect the run (a step is
   * "completed" while its run still waits on a signal, and a failed run's
   * steps are a mix of completed and failed).
   *
   * @param runId - The run the job belongs to
   * @param cleanType - The state being cleaned ("completed", "failed", ...)
   * @returns `keep` for active runs and status mismatches, `remove` for a match, `default` for unknown runs
   */
  cleanDecision(runId: string, cleanType: string): RunCleanDecision;
  /**
   * Deletes finished runs that have no job in the queue, like {@link forget}.
   * A queue clean finds runs through their jobs, so it misses these: runs whose
   * steps never needed a job (human tasks, control flow) and runs whose jobs
   * the queue dropped.
   *
   * @param cleanType - The state being cleaned; only "completed" and "failed" match runs
   * @param grace - Minimum time in ms since the run ended
   * @param limit - Most runs to delete, the oldest first
   * @returns How many runs were deleted
   */
  cleanWithoutJobs(cleanType: string, grace: number, limit: number): Promise<number>;
  /**
   * Status of every persisted run.
   *
   * @returns One entry per run
   */
  statuses(): { runId: string; status: dagRunStore.DagRunStatus }[];
  /**
   * Fails the runs a server restart interrupted. bunqueue's startup recovery
   * moves a job that was active at shutdown to the DLQ (or retries it)
   * without emitting a queue event, and steps that ran inline (control flow,
   * wait registration) leave nothing to resume. Such a run stays `running`
   * forever. A step counts as interrupted when it is `running` in an active
   * run last written before `writtenBefore` and its newest job is not queued
   * or active any more (or it has no job at all). Its run fails fast through
   * the kernel like any other step failure.
   *
   * @param writtenBefore - Only runs last updated before this epoch ms are
   *   checked (default: this process's start, so runs this process is
   *   dispatching are never touched)
   * @returns Number of runs failed
   */
  recoverInterrupted(writtenBefore?: number): Promise<number>;
  /**
   * Coordinator dependencies for code that delivers signals (signal routes,
   * the emit step, human tasks); they all go through `deliverSignal`.
   */
  readonly coordinatorDeps: DagCoordinatorDeps;
  /** Stops timers and unregisters the human task source. */
  dispose(): void;
}

/**
 * Creates the run lifecycle and subscribes it to the steps queue's events.
 * Re-arms the signal timeouts of runs that were waiting before a restart.
 *
 * @param deps - Queue, dispatch, broadcast, and lookup dependencies
 * @returns The run lifecycle
 */
export function createWorkflowRuns(deps: WorkflowRunsDeps): WorkflowRuns {
  const { stepsQueue, hitl, portal, log } = deps;

  /** All step jobs of a run, in any state. The only place that scans the queue for a run. */
  const jobsOf = async (runId: string) => runJobs(await stepsQueue.getAllJobs(), runId);

  /**
   * Runs and step jobs of a workflow. Jobs whose run record is gone count as
   * its runs, too. The run record decides otherwise: after a rename, older
   * jobs still carry the earlier name.
   */
  async function runsOf(workflowName: string) {
    // The queue first: no await between reading the runs and what the caller does with them.
    const allJobs = (await stepsQueue.getAllJobs()).map(stepData);
    const statuses = dagRunStore.getStatuses(workflowName);
    const known = new Set(statuses.map((run) => run.id));
    const jobs = allJobs.filter(
      (d) =>
        known.has(d.workflowRunId) || (d.workflowName === workflowName && dagRunStore.get(d.workflowRunId) === null),
    );
    const live =
      statuses.some((run) => dagRunStore.isActiveRunStatus(run.status)) ||
      jobs.some((d) => LIVE_JOB_STATES.has(d.state));
    return { jobs, runIds: new Set([...known, ...jobs.map((d) => d.workflowRunId)]), live };
  }

  /** Removes finished step jobs from the queue. */
  async function removeStepJobs(jobIds: string[]): Promise<string[]> {
    // removeJobs handles DLQ and completed jobs in one batch (completed ones
    // are requeued and removed under one queue pause so the worker cannot
    // re-run them), and drops their logs.
    const removed = await stepsQueue.removeJobs(jobIds);
    // Clients drop the whole job group, whatever each job's prior state.
    for (const jobId of jobIds) deps.broadcast({ type: "job_removed", jobId });
    return removed;
  }

  /** A run's jobs that will still be processed, in any {@link LIVE_JOB_STATES} (cancelled when the run fails). */
  const inFlightJobIds = async (runId: string): Promise<string[]> =>
    (await jobsOf(runId)).filter((s) => LIVE_JOB_STATES.has(s.state)).map((s) => s.id);

  /**
   * Withdraws a run's open waits: cancels their signals so nothing can
   * deliver to them any more, and clears their timeout timers.
   */
  const withdrawWaits = (runId: string): void => {
    for (const signal of signalStore.listWaitingForRun(runId)) {
      signalTimers.cancel(signal.id);
      signalStore.markCancelled(signal.id);
    }
  };

  const coordinatorDeps: DagCoordinatorDeps = {
    flowProducer: deps.flowProducer,
    sessionFactory: deps.sessionFactory,
    log,
    broadcast: (event) => {
      // Every failure path (cancellation included) announces workflow_failed;
      // a failed run's open human tasks and waits can no longer be answered.
      if (event.type === "workflow_failed") {
        cancelRunTasks(hitl, event.workflowRunId, `Workflow run failed: ${event.error}`);
        withdrawWaits(event.workflowRunId);
      }
      // A webhook call must not wait for a run that can no longer answer it.
      if (event.type === "workflow_failed" || event.type === "workflow_completed") {
        webhookCalls.wakeCallsOf(event.workflowRunId);
        portal?.runChanged(event.workflowRunId);
      }
      deps.broadcast(event);
    },
    getWorkflowDefinition: deps.getWorkflowDefinition,
    cancelJob: async (jobId, reason) => {
      await stepsQueue.cancelJob(jobId, reason ?? RUN_FAILED_CANCEL_REASON);
    },
    inFlightJobIds,
    hitl,
    variables: deps.variables,
  };

  // Answers, cancellations, and timeouts of human tasks drive their runs.
  const uninstallHumanTasks = hitl ? installHumanTaskSource({ hitl, coordinatorDeps, log, inFlightJobIds }) : null;

  // Timeout timers live in memory: re-arm the ones of runs still parked on a
  // signal from before the restart (elapsed deadlines fire immediately).
  const rearmed = signalTimers.rearmWaiting(signalTimeoutDeps(coordinatorDeps));
  if (rearmed > 0) log.info(`Re-armed ${rearmed} signal timeout(s)`);

  // --- Queue events -> coordinator + broadcasts ---

  stepsQueue.onEvent("active", ({ job }) => {
    if (!job) return;
    const d = stepData(job);
    deps.broadcast({
      type: "workflow_step_started",
      workflowRunId: d.workflowRunId,
      stepSlug: d.stepSlug,
      jobId: d.id,
    });
  });

  stepsQueue.onEvent("completed", async ({ job }) => {
    if (!job) return;
    const d = stepData(job);
    await handleDagStepCompletion(d.workflowRunId, d.stepSlug, job.returnvalue, d.id, coordinatorDeps);
  });

  /** Announces a failed attempt of a step job to connected clients. */
  const broadcastStepFailed = (d: ReturnType<typeof stepData>, error: string) =>
    deps.broadcast({
      type: "workflow_step_failed",
      workflowRunId: d.workflowRunId,
      stepSlug: d.stepSlug,
      jobId: d.id,
      error,
    });

  /** Fails the run of a terminally failed step job and tells other extensions. */
  async function failRunOfJob(d: ReturnType<typeof stepData>, error: string): Promise<void> {
    // Fail-fast: the coordinator cancels the run's in-flight jobs.
    await handleDagStepFailure(d.workflowRunId, d.stepSlug, error, coordinatorDeps);
    // A cancelled step was stopped on purpose: no error for others to analyze.
    if (isCancelReason(error)) return;
    // Domain event for cross-extension consumers (e.g. error-analyzer).
    deps.emitEvent({
      type: "workflow:step_failed",
      context: {
        source: "workflows",
        id: d.workflowRunId,
        workflowRunId: d.workflowRunId,
        workflowName: d.workflowName,
        stepSlug: d.stepSlug,
        jobId: d.id,
        error,
      },
    });
  }

  stepsQueue.onEvent("failed", async ({ failedReason, job }) => {
    if (!job) return;
    const d = stepData(job);
    // A job whose run record is gone (an orphan): nothing to fail.
    if (!dagRunStore.get(d.workflowRunId)) return;
    broadcastStepFailed(d, failedReason);
    // Only fail the run once the job is truly failed (not a retry delay).
    if (d.state !== "failed") return;
    await failRunOfJob(d, failedReason);
  });

  // --- Lifecycle operations ---

  async function start(
    wf: DagWorkflowDefinition,
    payload: unknown,
    initiatorUserId?: string,
    opts: { runId?: string; testRun?: boolean } = {},
  ): Promise<StartedRun> {
    const dispatchDepth = childDispatchDepth(wf.name);
    return startRun(wf, payload ?? null, coordinatorDeps, initiatorUserId, dispatchDepth, opts.runId, opts.testRun);
  }

  function forget(runs: ReadonlyMap<string, string | undefined>): void {
    if (runs.size === 0) return;
    const ids = [...runs.keys()];
    for (const runId of ids) {
      for (const signal of signalStore.listWaitingForRun(runId)) signalTimers.cancel(signal.id);
      cancelRunTasks(hitl, runId, "Workflow run deleted");
    }
    signalStore.deleteByRunIds(ids);
    webhookCalls.deleteByRunIds(ids);
    deleteUnusedVersions(dagRunStore.deleteByIds(ids));
    portal?.forgetRuns(ids);
    for (const runId of ids) webhookCalls.wakeCallsOf(runId);
    // Workflow views (run list, counts) drop the run, which no longer exists in the store.
    for (const [runId, workflowName] of runs) {
      deps.broadcast({ type: "workflow_run_removed", workflowRunId: runId, workflowName });
    }
  }

  /** The human tasks of a run by step, oldest first (a step in a loop has one per pass). */
  function tasksOf(runId: string): Map<string, HitlTaskRecord[]> {
    const byStep = new Map<string, HitlTaskRecord[]>();
    for (const task of hitl?.listBySource(WORKFLOW_TASK_SOURCE, runId) ?? []) {
      const { stepSlug } = task.source.ref as { stepSlug?: unknown };
      if (typeof stepSlug !== "string") continue;
      byStep.set(stepSlug, [...(byStep.get(stepSlug) ?? []), task]);
    }
    return byStep;
  }

  /** The assignees of a task by name. */
  const assigneeNames = (task: HitlTaskRecord) => ({
    users: task.assignees.users.map((id) => hitl?.describeUser(id)?.username ?? id),
    roles: task.assignees.roles,
  });

  /** The history of a task with names instead of IDs. */
  function taskHistory(task: HitlTaskRecord): RunHumanTaskEvent[] {
    return (hitl?.listEvents(task.id) ?? []).map(({ at, kind, actorId, data }) => {
      const actor = actorId ? hitl?.describeUser(actorId) : null;
      const outcome = data?.outcome;
      return {
        at,
        kind,
        actor: actor ? (actor.displayName ?? actor.username) : null,
        ...(typeof outcome === "string"
          ? { outcome: task.outcomes.find((o) => o.id === outcome)?.label ?? outcome }
          : {}),
        ...(typeof data?.reason === "string" ? { reason: data.reason } : {}),
        ...(isNotificationEvent(kind) && Array.isArray(data?.users) ? { users: data.users as string[] } : {}),
        ...(typeof data?.error === "string" ? { error: data.error } : {}),
      };
    });
  }

  /** Describes a task for the run page. */
  const describeTask = (task: HitlTaskRecord): RunHumanTask => ({
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueAt: task.dueAt,
    createdAt: task.createdAt,
    assignees: assigneeNames(task),
    answerable: task.status === "open" && (hitl?.anyAssigneeCanAnswer(task) ?? false),
    history: taskHistory(task),
  });

  /** The history of a task as log lines: its step runs without a job and has no logs of its own. */
  function taskLogs(task: HitlTaskRecord): RunStepLogs["steps"][number]["logs"] {
    const { users, roles } = assigneeNames(task);
    const assigned = [...users, ...roles.map((role) => `role ${role}`)].join(", ");
    return taskHistory(task).map((event) => ({
      message: `Task "${task.title}" ${taskEventText(event, assigned)}`,
      timestamp: event.at,
    }));
  }

  return {
    coordinatorDeps,
    start,
    forget,

    async rerun(runId, initiatorUserId, mayTest) {
      const run = dagRunStore.get(runId);
      if (!run) return { ok: false, reason: "run_not_found" };
      if (run.status !== "completed" && run.status !== "failed") return { ok: false, reason: "not_finished" };
      const selected = deps.selectManualStart(run.workflowName, run.testRun, mayTest);
      if (!selected.ok) {
        return { ok: false, reason: selected.reason === "not_found" ? "workflow_not_found" : "not_approved" };
      }
      const { definition, testRun } = selected;
      const started = await start(definition, run.triggerPayload, initiatorUserId, { testRun });
      log.info(`Re-ran ${run.status} workflow run ${runId} as ${started.workflowRunId}`);
      return { ok: true, ...started };
    },

    async describe(runId, opts = {}) {
      const run = dagRunStore.get(runId);
      if (!run) return null;
      const wf = definitionOfRun(run, deps.getWorkflowDefinition);
      const viewer = opts.resultsFor;
      const includeResults =
        viewer !== undefined &&
        (viewer.isAdmin || (viewer.userId !== undefined && run.createdByUserId === viewer.userId));

      // A run may have more than one step paused concurrently.
      const waitingSignalsByStep = new Map<string, signalStore.SignalRecord>();
      for (const signal of signalStore.listWaitingForRun(runId)) {
        waitingSignalsByStep.set(signal.stepSlug, signal);
      }
      const tasksByStep = new Map([...tasksOf(runId)].map(([slug, tasks]) => [slug, tasks[tasks.length - 1]!]));

      const chosenBranches: Record<string, string> = {};
      for (const [slug, result] of Object.entries(run.stepResults)) {
        if (result && typeof result === "object" && "chosenBranch" in result) {
          chosenBranches[slug] = (result as { chosenBranch: string }).chosenBranch;
        } else if (result && typeof result === "object" && "matched" in result) {
          chosenBranches[slug] = (result as { matched: string }).matched;
        }
      }

      // The run ID is not a job ID: the UI fetches a step's logs by its job.
      const stepJobIds = buildStepJobIdMap(await jobsOf(runId));

      const steps = Object.entries(run.stepStatuses).map(([slug, status]) => {
        const stepDef = wf?.steps[slug];
        const entry: RunStepDescription = {
          slug,
          type: stepDef?.type ?? "unknown",
          status,
          jobId: stepJobIds.get(slug) ?? "",
        };
        // Control-flow nodes run inline (no job, no logs): expose how they decided.
        const evaluation = describeControlFlowStep(stepDef, run.stepResults[slug]);
        if (evaluation) entry.evaluation = evaluation;
        // A step that failed without a job failed inline in the coordinator;
        // the run's failure reason is its only error record.
        if (status === "failed" && !entry.jobId && run.failureReason) entry.error = run.failureReason;
        if (includeResults && slug in run.stepResults) entry.result = run.stepResults[slug];
        const signal = waitingSignalsByStep.get(slug);
        if (signal) {
          entry.waitEvent = signal.event;
          entry.waitInputSchema = signal.inputSchema as Record<string, unknown> | null;
          entry.waitSignalId = signal.id;
          entry.waitScope = signal.scope;
          entry.waitCorrelationKey = signal.correlationKey;
        }
        const task = tasksByStep.get(slug);
        if (task) entry.humanTask = describeTask(task);
        return entry;
      });

      return {
        runId,
        workflowName: run.workflowName,
        status: run.status,
        ...(run.failureReason ? { failureReason: run.failureReason } : {}),
        trigger: wf?.trigger ?? null,
        version: versionNumberOfRun(run),
        testRun: run.testRun,
        definition: wf ? { steps: wf.steps, edges: wf.edges } : null,
        ...(includeResults ? { triggerPayload: run.triggerPayload ?? null } : {}),
        ...(viewer !== undefined && !includeResults ? { resultsHidden: true as const } : {}),
        chosenBranches,
        steps,
      };
    },

    async stepLogs(runId) {
      const run = dagRunStore.get(runId);
      const jobs = (await jobsOf(runId)).sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
      if (jobs.length === 0 && !run) return null;

      const jobEntry = async (s: (typeof jobs)[number]): Promise<RunStepLogs["steps"][number]> => {
        const jobLogs = await stepsQueue.getJobLogs(s.id);
        return { slug: s.stepSlug, type: s.stepDef.type, status: s.state, logs: jobLogs.logs, count: jobLogs.count };
      };

      const wf = run ? definitionOfRun(run, deps.getWorkflowDefinition) : undefined;
      const tasks = tasksOf(runId);
      const entries: Promise<RunStepLogs["steps"][number]>[] = [];
      const listed = new Set<string>();
      for (const [slug, status] of Object.entries(run?.stepStatuses ?? {})) {
        listed.add(slug);
        const stepJobs = jobs.filter((j) => j.stepSlug === slug);
        if (stepJobs.length > 0) {
          entries.push(...stepJobs.map(jobEntry));
          continue;
        }
        // No job: the coordinator handled the step inline, so the run record
        // is its only trace (see `describe`).
        const stepDef = wf?.steps[slug];
        const logs = [
          ...(tasks.get(slug) ?? []).flatMap(taskLogs),
          ...inlineStepLogs(status, describeControlFlowStep(stepDef, run?.stepResults[slug]), run),
        ];
        entries.push(Promise.resolve({ slug, type: stepDef?.type ?? "unknown", status, logs, count: logs.length }));
      }
      // Jobs of steps the run record does not know (the record is gone).
      entries.push(...jobs.filter((j) => !listed.has(j.stepSlug)).map(jobEntry));

      return { runId, steps: await Promise.all(entries) };
    },

    async cancel(runId, cancelledBy) {
      const run = dagRunStore.get(runId);
      if (!run) return { ok: false, reason: "run_not_found" };
      if (!dagRunStore.isActiveRunStatus(run.status)) return { ok: false, reason: "not_active" };
      const reason = cancelReason(cancelledBy ? { user: cancelledBy } : undefined);
      // The run can end between the check above and the kernel's transition.
      if (!(await cancelRun(runId, reason, coordinatorDeps))) return { ok: false, reason: "not_active" };
      log.info(`Cancelled workflow run ${runId} (${reason})`);
      return { ok: true };
    },

    async remove(runId) {
      const run = dagRunStore.get(runId);
      const jobs = await jobsOf(runId);
      if (jobs.length === 0 && !run) return { ok: false, reason: "run_not_found" };
      if (run && dagRunStore.isActiveRunStatus(run.status)) return { ok: false, reason: "not_finished" };
      // A queued or running job cannot be removed safely (it would report to a
      // deleted run, or keep running): it has to end first.
      if (jobs.some((d) => LIVE_JOB_STATES.has(d.state))) return { ok: false, reason: "jobs_live" };

      const removed = await removeStepJobs(jobs.map((d) => d.id));
      forget(new Map([[runId, run?.workflowName]]));

      log.info(`Deleted workflow run ${runId} (${removed.length}/${jobs.length} jobs removed)`);
      return { ok: true, removed, total: jobs.length };
    },

    async hasLiveRuns(workflowName) {
      return (await runsOf(workflowName)).live;
    },

    async removeAllOf(workflowName) {
      const { jobs, runIds, live } = await runsOf(workflowName);
      if (live) return { ok: false };
      if (jobs.length > 0) await removeStepJobs(jobs.map((d) => d.id));
      forget(new Map([...runIds].map((runId) => [runId, workflowName])));
      if (runIds.size > 0) log.info(`Deleted all ${runIds.size} run(s) of workflow "${workflowName}"`);
      return { ok: true, removed: runIds.size };
    },

    cleanDecision(runId, cleanType) {
      const run = dagRunStore.get(runId);
      if (!run) return "default";
      if (dagRunStore.isActiveRunStatus(run.status)) return "keep";
      return run.status === cleanType ? "remove" : "keep";
    },

    async cleanWithoutJobs(cleanType, grace, limit) {
      if (cleanType !== "completed" && cleanType !== "failed") return 0;
      // Only runs that ended before the queue is read: the jobs of a run that
      // ends meanwhile may be missing from the list.
      const endedUntil = Date.now() - grace;
      const withJobs = new Set((await stepsQueue.getAllJobs()).map((job) => stepData(job).workflowRunId));
      const runs = dagRunStore
        .listByStatus(cleanType, endedUntil)
        .filter((run) => !withJobs.has(run.id))
        .slice(0, limit);
      forget(new Map(runs.map((run) => [run.id, run.workflowName])));
      if (runs.length > 0) log.info(`Deleted ${runs.length} ${cleanType} workflow run(s) without jobs`);
      return runs.length;
    },

    statuses() {
      return dagRunStore.getStatuses().map((run) => ({ runId: run.id, status: run.status }));
    },

    async recoverInterrupted(writtenBefore = performance.timeOrigin) {
      // Snapshot the candidates before the first await: a run started while
      // the queue is scanned is written by this process and must not match.
      const candidates = dagRunStore
        .getAll()
        .filter(
          (run) =>
            dagRunStore.isActiveRunStatus(run.status) &&
            run.updatedAt < writtenBefore &&
            Object.values(run.stepStatuses).includes("running"),
        );
      if (candidates.length === 0) return 0;

      const allJobs = await stepsQueue.getAllJobs();
      let failedRuns = 0;
      for (const run of candidates) {
        const jobs = runJobs(allJobs, run.id);
        for (const [slug, status] of Object.entries(run.stepStatuses)) {
          if (status !== "running") continue;
          // An iterator body has one job per iteration: the newest one counts.
          const job = jobs
            .filter((j) => j.stepSlug === slug)
            .reduce<(typeof jobs)[number] | undefined>(
              (newest, j) => (!newest || (j.timestamp ?? 0) >= (newest.timestamp ?? 0) ? j : newest),
              undefined,
            );
          if (job && LIVE_JOB_STATES.has(job.state)) continue;

          const reason = job
            ? `Step was interrupted by a server restart (job ${job.id} is ${job.state})`
            : "Step was interrupted by a server restart";
          log.warn(`Failing workflow run ${run.id} at step "${slug}": ${reason}`);
          if (job) {
            // The step panel shows a job step's logs: end them the way the worker
            // ends a failed step's, or they stop mid-step without a reason.
            try {
              await stepsQueue.appendJobLog(job.id, `Step "${slug}" failed: ${reason}`);
            } catch (err) {
              log.warn(`Could not log the interruption of step "${slug}" to job ${job.id}:`, err);
            }
            broadcastStepFailed(job, reason);
            await failRunOfJob(job, reason);
          } else {
            await handleDagStepFailure(run.id, slug, reason, coordinatorDeps);
          }
          failedRuns++;
          // The run failed fast: its other open steps are swept and cancelled.
          break;
        }
      }
      return failedRuns;
    },

    dispose() {
      signalTimers.cleanup();
      uninstallHumanTasks?.();
    },
  };
}

/**
 * One line about an event of a human task, without the task's title.
 *
 * @param event - The event
 * @param assigned - Who the task is assigned to now
 * @returns The text, e.g. `answered by Alice: Approve`
 */
function taskEventText(event: RunHumanTaskEvent, assigned: string): string {
  const by = event.actor ? ` by ${event.actor}` : "";
  const reason = event.reason ? `: ${event.reason}` : "";
  switch (event.kind) {
    case "created":
      return `created, assigned to ${assigned}`;
    case "completed":
      return `answered${by}: ${event.outcome ?? "?"}`;
    case "expired":
      return "expired without an answer";
    case "notified":
      return `announced to ${event.users?.join(", ")}`;
    case "notify_failed":
      return `could not be announced to ${event.users?.join(", ")}: ${event.error ?? "?"}`;
    case "notify_unreachable":
      return `not announced to ${event.users?.join(", ")}: no notification channel reaches them`;
    default:
      return `${event.kind}${by}${reason}`;
  }
}

/**
 * Synthesized log lines for a step that ran without a job.
 *
 * @param status - The step's run-record status
 * @param evaluation - The control-flow decision, for `if` and `case` nodes
 * @param run - The run record (for the failure reason and its time)
 * @returns The lines; empty when the record holds nothing to report
 */
function inlineStepLogs(
  status: string,
  evaluation: ControlFlowEvaluation | undefined,
  run: dagRunStore.DagWorkflowRun | null,
): RunStepLogs["steps"][number]["logs"] {
  const timestamp = run?.updatedAt ?? 0;
  if (evaluation) {
    const value = evaluation.value === undefined ? "" : ` (value: ${JSON.stringify(evaluation.value)})`;
    const fallback = evaluation.fallback ? ", fallback" : "";
    return [{ message: `${evaluation.expression}${value} -> branch "${evaluation.branch}"${fallback}`, timestamp }];
  }
  // A step that failed inline: the run's failure reason is its only error record.
  if (status === "failed" && run?.failureReason) return [{ message: `Error: ${run.failureReason}`, timestamp }];
  return [];
}
