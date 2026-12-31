/**
 * DAG Run Store - SQLite-backed persistence for DAG workflow run state.
 *
 * Tracks per-run edge states, step statuses, step results, and overall
 * run status. Designed for the DAG execution model where coordination
 * is driven by edge state transitions rather than a linear cursor.
 *
 * @module
 */

import type { RunTemplateInfo } from "@shared/workflows";
import { publicBaseUrl } from "@src/config";
import { and, asc, count, desc, eq, lte, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { initApprovalStore } from "./approvalStore";
import type { DagRunStatus, EdgeState, RunPatch, StepStatus } from "./runKernel";
import { workflowRuns } from "./runSchema";
import { initVersionStore } from "./versionStore";

// Run status types and the active-status rule belong to the run kernel;
// re-exported here for callers that only read runs.
export type { DagRunStatus, EdgeState, RunPatch, StepStatus } from "./runKernel";
export { isActiveRunStatus } from "./runKernel";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * A DAG workflow run record.
 *
 * Represents the durable state of a single DAG workflow execution,
 * including edge states for join barrier coordination.
 */
export interface DagWorkflowRun {
  /** UUID run identifier. */
  id: string;
  /** Workflow definition name. */
  workflowName: string;
  /** Current run status. */
  status: DagRunStatus;
  /** Edge states keyed by edge ID (format: "from:to" or "from:to:branch"). */
  edgeStates: Record<string, EdgeState>;
  /** Step statuses keyed by slug. */
  stepStatuses: Record<string, StepStatus>;
  /** Accumulated step results keyed by step slug. */
  stepResults: Record<string, unknown>;
  /** Trigger payload (nullable). */
  triggerPayload: unknown;
  /** Failure reason (when status is "failed"). */
  failureReason: string | null;
  /** How many runs deep this run was started from another run (0 = not started from a run). */
  dispatchDepth: number;
  /** Id of the person who started the run (null when a trigger or the portal did). */
  createdByUserId: string | null;
  /** The definition version the run executes (null for runs from before versions were stored). */
  versionId: string | null;
  /** Whether the run executes a definition nobody approved (see `runConsumer.ts`). */
  testRun: boolean;
  /** Creation timestamp (epoch ms). */
  createdAt: number;
  /** Last update timestamp (epoch ms). */
  updatedAt: number;
}

// ---------------------------------------------------------------------------
// Edge ID helpers
// ---------------------------------------------------------------------------

/** Deterministic edge id (`from:to[:branch]`), defined with the other graph rules in shared/. */
export { edgeId } from "@shared/workflowTopology";

// ---------------------------------------------------------------------------
// Module-level DB
// ---------------------------------------------------------------------------

/** Module-level DB reference - set by {@link initDagRunStore}. */
let db: BunSQLiteDatabase<Record<string, unknown>>;

/**
 * Initializes the DAG Run Store, and the version and approval stores runs depend on, with a database instance.
 * Must be called before any other store function.
 *
 * @param database - The shared Drizzle database instance
 */
export function initDagRunStore(database: BunSQLiteDatabase<Record<string, unknown>>): void {
  db = database;
  initVersionStore(database);
  initApprovalStore(database);
}

// ---------------------------------------------------------------------------
// Row conversion
// ---------------------------------------------------------------------------

/**
 * Converts a database row to a {@link DagWorkflowRun}.
 *
 * The `stepResults` column holds step results, step statuses, and edge states
 * as one combined JSON object:
 * `{ "__statuses": {...}, "__edges": {...}, ...stepResults }`
 *
 * @param row - Raw row from the workflow_runs table
 * @returns The deserialized DAG workflow run record
 */
function rowToRun(row: typeof workflowRuns.$inferSelect): DagWorkflowRun {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(row.stepResults) as Record<string, unknown>;
  } catch {
    parsed = {};
  }

  // Extract DAG-specific fields from the combined JSON
  const edgeStates = (parsed.__edges as Record<string, EdgeState>) ?? {};
  const stepStatuses = (parsed.__statuses as Record<string, StepStatus>) ?? {};

  // Step results are everything except the internal fields
  const stepResults: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (key !== "__edges" && key !== "__statuses") {
      stepResults[key] = value;
    }
  }

  let triggerPayload: unknown = null;
  if (row.triggerPayload !== null) {
    try {
      triggerPayload = JSON.parse(row.triggerPayload);
    } catch {
      triggerPayload = row.triggerPayload;
    }
  }

  return {
    id: row.id,
    workflowName: row.workflowName,
    status: row.status as DagRunStatus,
    edgeStates,
    stepStatuses,
    stepResults,
    triggerPayload,
    failureReason: row.failureReason,
    createdByUserId: row.createdByUserId ?? null,
    dispatchDepth: row.dispatchDepth ?? 0,
    versionId: row.versionId ?? null,
    testRun: row.testRun,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Serializes the DAG run state into the `stepResults` column format.
 *
 * Combines edge states, step statuses, and step results into a single JSON object.
 */
function serializeState(run: Pick<DagWorkflowRun, "edgeStates" | "stepStatuses" | "stepResults">): string {
  return JSON.stringify({
    __edges: run.edgeStates,
    __statuses: run.stepStatuses,
    ...run.stepResults,
  });
}

// ---------------------------------------------------------------------------
// CRUD operations
// ---------------------------------------------------------------------------

/**
 * Creates a new DAG workflow run record.
 *
 * @param run - The run data (timestamps are auto-generated)
 * @returns The created run with timestamps
 */
export function create(
  run: Omit<
    DagWorkflowRun,
    "createdAt" | "updatedAt" | "createdByUserId" | "dispatchDepth" | "versionId" | "testRun"
  > & {
    createdByUserId?: string | null;
    dispatchDepth?: number;
    versionId?: string | null;
    testRun?: boolean;
  },
): DagWorkflowRun {
  const now = Date.now();
  const dispatchDepth = run.dispatchDepth ?? 0;
  const record = {
    id: run.id,
    workflowName: run.workflowName,
    status: run.status,
    stepResults: serializeState(run),
    triggerPayload: run.triggerPayload != null ? JSON.stringify(run.triggerPayload) : null,
    failureReason: run.failureReason,
    createdByUserId: run.createdByUserId ?? null,
    dispatchDepth,
    versionId: run.versionId ?? null,
    testRun: run.testRun ?? false,
    createdAt: now,
    updatedAt: now,
  };

  db.insert(workflowRuns).values(record).run();

  return {
    ...run,
    createdByUserId: run.createdByUserId ?? null,
    dispatchDepth,
    versionId: run.versionId ?? null,
    testRun: run.testRun ?? false,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Retrieves a DAG workflow run by ID.
 *
 * @param runId - The run identifier
 * @returns The run record, or null if not found
 */
export function get(runId: string): DagWorkflowRun | null {
  const row = db.select().from(workflowRuns).where(eq(workflowRuns.id, runId)).get();
  return row ? rowToRun(row) : null;
}

/**
 * Builds the `run` template namespace values for a run.
 *
 * @param run - The run record
 * @returns The run's ID, workflow name, creator, UI base URL, and run page link
 */
export function toRunTemplateInfo(
  run: Pick<DagWorkflowRun, "id" | "workflowName" | "createdByUserId">,
): RunTemplateInfo {
  const baseUrl = publicBaseUrl();
  return {
    id: run.id,
    workflow: run.workflowName,
    createdBy: run.createdByUserId,
    baseUrl,
    url: `${baseUrl}/#/workflows/${encodeURIComponent(run.workflowName)}/runs/${encodeURIComponent(run.id)}`,
  };
}

/**
 * Builds a SQLite JSON path from object keys, quoting every label.
 *
 * Unquoted, a key is parsed as path syntax: an edge id with branch `v1.0`
 * would write nested objects and one with `a[1]` would be dropped. SQLite
 * reads a quoted label as a JSON string body, so `JSON.stringify` escapes
 * quotes, backslashes and control characters correctly.
 *
 * @param keys - Object keys from the root down
 * @returns The JSON path, e.g. `$."__edges"."a:b:v1.0"`
 */
export function jsonPathOf(...keys: string[]): string {
  return `$${keys.map((k) => `.${JSON.stringify(k)}`).join("")}`;
}

/**
 * Updates a single step's status.
 *
 * Writes outside the run kernel; production code changes run state only
 * through {@link applyPatch}. Kept for setting up run state directly (tests).
 *
 * @param runId - The run identifier
 * @param slug - The step slug
 * @param status - The new step status
 */
export function updateStepStatus(runId: string, slug: string, status: StepStatus): void {
  const jsonPath = jsonPathOf("__statuses", slug);
  const jsonValue = JSON.stringify(status);

  db.update(workflowRuns)
    .set({
      stepResults: sql`json_set(${workflowRuns.stepResults}, ${jsonPath}, json(${jsonValue}))`,
      updatedAt: Date.now(),
    })
    .where(eq(workflowRuns.id, runId))
    .run();
}

/** Path/value pairs per `json_set` call in {@link applyPatch}. */
const PATCH_BATCH = 40;

/**
 * Applies a patch in one statement. Each step status, edge state and result is
 * written with its own `json_set`, never by replacing the whole blob, so keys
 * written concurrently by another handler survive.
 *
 * @param runId - The run identifier
 * @param patch - The changes to apply
 */
export function applyPatch(runId: string, patch: RunPatch): void {
  const writes: [string, unknown][] = [
    ...Object.entries(patch.stepResults).map(([slug, value]): [string, unknown] => [jsonPathOf(slug), value]),
    ...Object.entries(patch.stepStatuses).map(([slug, value]): [string, unknown] => [
      jsonPathOf("__statuses", slug),
      value,
    ]),
    ...Object.entries(patch.edgeStates).map(([key, value]): [string, unknown] => [jsonPathOf("__edges", key), value]),
  ];
  if (writes.length === 0 && patch.status === undefined) return;

  // json_set takes many path/value pairs; batch them to stay well below
  // SQLite's function-argument and expression-depth limits.
  let expr = sql`${workflowRuns.stepResults}`;
  for (let i = 0; i < writes.length; i += PATCH_BATCH) {
    const pairs = writes
      .slice(i, i + PATCH_BATCH)
      .map(([path, value]) => sql`${path}, json(${JSON.stringify(value) ?? "null"})`);
    expr = sql`json_set(${expr}, ${sql.join(pairs, sql`, `)})`;
  }

  db.update(workflowRuns)
    .set({
      ...(writes.length > 0 ? { stepResults: expr } : {}),
      ...(patch.status !== undefined ? { status: patch.status, failureReason: patch.failureReason ?? null } : {}),
      updatedAt: Date.now(),
    })
    .where(eq(workflowRuns.id, runId))
    .run();
}

/**
 * Updates the run status and optional failure reason.
 *
 * Writes outside the run kernel; production code changes run state only
 * through {@link applyPatch}. Kept for setting up run state directly (tests).
 *
 * @param runId - The run identifier
 * @param status - The new status value
 * @param failureReason - Optional failure reason (relevant when status is "failed")
 */
export function updateStatus(runId: string, status: DagRunStatus, failureReason?: string): void {
  db.update(workflowRuns)
    .set({
      status,
      failureReason: failureReason ?? null,
      updatedAt: Date.now(),
    })
    .where(eq(workflowRuns.id, runId))
    .run();
}

/**
 * Retrieves a page of a workflow's runs, newest first. Only the requested
 * rows are read and parsed, so the cost does not grow with the run history.
 *
 * @param name - The workflow definition name
 * @param limit - Maximum number of runs
 * @param offset - Number of newer runs to skip
 * @returns Up to `limit` runs, newest first
 */
export function getRecentByWorkflowName(name: string, limit: number, offset = 0): DagWorkflowRun[] {
  const rows = db
    .select()
    .from(workflowRuns)
    .where(eq(workflowRuns.workflowName, name))
    .orderBy(desc(workflowRuns.createdAt), desc(workflowRuns.id))
    .limit(limit)
    .offset(offset)
    .all();
  return rows.map(rowToRun);
}

/**
 * Counts the runs of every workflow by status in one query, without reading
 * the run blobs.
 *
 * @returns Per workflow name, the number of runs in each status that occurs
 */
export function countByWorkflowAndStatus(): Map<string, Partial<Record<DagRunStatus, number>>> {
  const rows = db
    .select({ workflowName: workflowRuns.workflowName, status: workflowRuns.status, count: count() })
    .from(workflowRuns)
    .groupBy(workflowRuns.workflowName, workflowRuns.status)
    .all();
  const counts = new Map<string, Partial<Record<DagRunStatus, number>>>();
  for (const row of rows) {
    const perStatus = counts.get(row.workflowName) ?? {};
    perStatus[row.status as DagRunStatus] = row.count;
    counts.set(row.workflowName, perStatus);
  }
  return counts;
}

/**
 * Lists the id and status of every run, without reading the run blobs.
 *
 * @param workflowName - Only the runs of this workflow
 * @returns One entry per run
 */
export function getStatuses(workflowName?: string): { id: string; status: DagRunStatus }[] {
  return db
    .select({ id: workflowRuns.id, status: workflowRuns.status })
    .from(workflowRuns)
    .where(workflowName === undefined ? undefined : eq(workflowRuns.workflowName, workflowName))
    .all()
    .map((row) => ({ id: row.id, status: row.status as DagRunStatus }));
}

/**
 * Lists the runs with a status that were last updated up to a point in time,
 * oldest first, without reading the run blobs.
 *
 * @param status - The run status
 * @param updatedUntil - Latest update time (epoch ms, inclusive)
 * @returns Run and workflow name per run
 */
export function listByStatus(status: DagRunStatus, updatedUntil: number): { id: string; workflowName: string }[] {
  return db
    .select({ id: workflowRuns.id, workflowName: workflowRuns.workflowName })
    .from(workflowRuns)
    .where(and(eq(workflowRuns.status, status), lte(workflowRuns.updatedAt, updatedUntil)))
    .orderBy(asc(workflowRuns.updatedAt))
    .all();
}

/**
 * Retrieves all DAG runs across every workflow.
 *
 * Intended for lightweight bulk status lookups (e.g. enriching workflow
 * group badges in the job list) so callers do not have to fan out one
 * request per workflow definition.
 *
 * @returns Array of all persisted runs
 */
export function getAll(): DagWorkflowRun[] {
  const rows = db.select().from(workflowRuns).all();
  return rows.map(rowToRun);
}

/**
 * Deletes DAG workflow run records by their IDs.
 *
 * @param ids - Array of run IDs to delete
 * @returns The definition versions the deleted runs used, each once
 */
export function deleteByIds(ids: string[]): string[] {
  const versionIds = new Set<string>();
  for (const id of ids) {
    const deleted = db
      .delete(workflowRuns)
      .where(eq(workflowRuns.id, id))
      .returning({ versionId: workflowRuns.versionId })
      .all();
    for (const { versionId } of deleted) if (versionId) versionIds.add(versionId);
  }
  return [...versionIds];
}
