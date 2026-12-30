/**
 * Workflow Approval Store - which version of a workflow people approved, and
 * whether it may start on its own.
 *
 * The workflow file is a working copy the agent can write. Automatic starts use
 * only the approved version stored here, so changing the file changes nothing
 * that runs unattended. See `startSelection.ts` for which start uses what.
 *
 * @module
 */

import type { WorkflowApproval } from "@shared/workflows";
import { appConfig } from "@src/db/schema";
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { workflowBindings } from "./bindingSchema";
import type { DagWorkflowDefinition } from "./schemas";
import {
  definitionHash,
  deleteVersionsOf,
  getVersionInfo,
  markVersionApproved,
  moveHistory,
  type VersionOrigin,
} from "./versionStore";

/** Module-level DB reference - set by {@link initApprovalStore}. */
let db: BunSQLiteDatabase<Record<string, unknown>>;

/** `app_config` key that marks the one-time adoption of existing workflows as done. */
const ADOPTED_KEY = "workflows.approvalAdopted";

/** What people decided about a workflow. */
export interface WorkflowBinding {
  workflowName: string;
  /** The approved version, or null while none is approved. */
  approvedVersionId: string | null;
  /** Whether automatic starts are switched on. */
  autoStart: boolean;
  /** Its name before it was renamed, while nobody has approved it under the new one. */
  renamedFrom: string | null;
}

/**
 * Initializes the approval store with a database instance. Called by
 * `initDagRunStore`, like the version store it builds on.
 *
 * @param database - The shared Drizzle database instance
 */
export function initApprovalStore(database: BunSQLiteDatabase<Record<string, unknown>>): void {
  db = database;
}

/**
 * Reads what was decided about a workflow.
 *
 * @param workflowName - The workflow name
 * @returns The binding; without an approved version, switched off, and not renamed when nothing is stored
 */
export function getBinding(workflowName: string): WorkflowBinding {
  const row = db.select().from(workflowBindings).where(eq(workflowBindings.workflowName, workflowName)).get();
  return row ?? { workflowName, approvedVersionId: null, autoStart: false, renamedFrom: null };
}

/**
 * Lists every stored binding.
 *
 * @returns The bindings, also those of workflows whose file is gone
 */
export function listBindings(): WorkflowBinding[] {
  return db.select().from(workflowBindings).all();
}

/**
 * Decides whether a workflow may start without a person asking for it: from
 * its event trigger, from another workflow (`start-workflow`,
 * `ctx.workflows.dispatch`), or from the portal. This is the only place that
 * rule lives.
 *
 * @param binding - What was decided about the workflow
 * @returns True when a version is approved and automatic starts are on
 */
export function isAutoStartable(binding: Pick<WorkflowBinding, "approvedVersionId" | "autoStart">): boolean {
  return binding.approvedVersionId !== null && binding.autoStart;
}

/** Writes parts of a binding, creating it when there is none. */
function writeBinding(workflowName: string, values: Partial<Omit<WorkflowBinding, "workflowName">>): void {
  db.insert(workflowBindings)
    .values({ workflowName, ...values })
    .onConflictDoUpdate({ target: workflowBindings.workflowName, set: values })
    .run();
}

/**
 * Records under which name a workflow was known before, or that it was not renamed after all.
 *
 * @param workflowName - The workflow name
 * @param renamedFrom - The earlier name, or null
 */
export function setRenamedFrom(workflowName: string, renamedFrom: string | null): void {
  writeBinding(workflowName, { renamedFrom });
}

/**
 * Approves a definition: from now on automatic and manual starts use it. The
 * switch for automatic starts stays as it is unless `autoStart` is given.
 *
 * A renamed workflow takes over the versions, the runs and the switch of its
 * earlier name with it. This is the only place that does, because the approval
 * is what allows the content to use the grants of the new name.
 *
 * @param definition - The validated definition a person approved
 * @param approval - Who approved it, where, and optionally the new state of the switch
 * @returns The number of the approved version
 */
export function approveDefinition(
  definition: DagWorkflowDefinition,
  approval: { userId: string | null; origin: VersionOrigin; autoStart?: boolean },
): number {
  const { renamedFrom } = getBinding(definition.name);
  if (renamedFrom !== null) {
    return db.transaction(() => {
      const { autoStart } = getBinding(renamedFrom);
      moveHistory(renamedFrom, definition.name);
      db.delete(workflowBindings).where(eq(workflowBindings.workflowName, renamedFrom)).run();
      writeBinding(definition.name, { renamedFrom: null, autoStart });
      return approveDefinition(definition, approval);
    });
  }
  const version = markVersionApproved(definition, approval.userId, approval.origin);
  writeBinding(definition.name, {
    approvedVersionId: version.id,
    ...(approval.autoStart === undefined ? {} : { autoStart: approval.autoStart }),
  });
  return version.number;
}

/**
 * Switches the automatic starts of a workflow on or off.
 *
 * @param workflowName - The workflow name
 * @param autoStart - The new state
 */
export function setAutoStart(workflowName: string, autoStart: boolean): void {
  writeBinding(workflowName, { autoStart });
}

/**
 * Forgets a deleted workflow's approval and versions, so a new one with the
 * same name starts from scratch. Its runs are deleted first (`removeAllOf` in
 * `workflowRuns.ts`): a run that is left keeps the version it executes.
 *
 * @param workflowName - The workflow name
 */
export function forgetWorkflow(workflowName: string): void {
  db.delete(workflowBindings).where(eq(workflowBindings.workflowName, workflowName)).run();
  deleteVersionsOf(workflowName);
}

/**
 * Compares a workflow's file with its approved version.
 *
 * @param definition - The definition in the file
 * @param binding - What was decided about the workflow
 * @returns The approval as the API reports it
 */
export function describeApproval(
  definition: DagWorkflowDefinition,
  binding: WorkflowBinding = getBinding(definition.name),
): WorkflowApproval {
  const hash = definitionHash(definition);
  const version = binding.approvedVersionId === null ? undefined : getVersionInfo(binding.approvedVersionId);
  if (!version) return { state: "none", hash, version: null, approvedAt: null, renamedFrom: describeRename(binding) };
  return {
    state: version.hash === hash ? "approved" : "pending",
    hash,
    version: version.number,
    approvedAt: version.approvedAt,
    renamedFrom: null,
  };
}

/** What a renamed workflow takes over once it is approved. */
function describeRename({ renamedFrom }: WorkflowBinding): WorkflowApproval["renamedFrom"] {
  if (renamedFrom === null) return null;
  const { approvedVersionId, autoStart } = getBinding(renamedFrom);
  const version = approvedVersionId === null ? undefined : getVersionInfo(approvedVersionId);
  return { name: renamedFrom, version: version?.number ?? null, autoStart: version !== undefined && autoStart };
}

/**
 * Takes over the workflows that exist when Palim is updated to a version with
 * approvals: everything that started on its own until now counts as approved.
 * The version's origin `migration` records that no person did it. Drafts and
 * workflows with `enabled: false` did not start on their own and stay without
 * an approval.
 *
 * Runs exactly once per installation. Otherwise every restart would approve
 * whatever the agent wrote in the meantime.
 *
 * @param definitions - The loaded workflows
 * @returns How many workflows were taken over, or null when this was done before
 */
export function adoptExistingWorkflows(definitions: Iterable<DagWorkflowDefinition>): number | null {
  // COMPAT(workflow-approval): installations from before approvals have workflows nobody approved.
  // Removable in a major release, once updates from versions without approvals are no longer
  // supported; the marker must then still be set on new installations or go as well.
  // See OpenTodo "COMPAT(workflow-approval)".
  if (db.select().from(appConfig).where(eq(appConfig.key, ADOPTED_KEY)).get()) return null;
  let adopted = 0;
  db.transaction(() => {
    for (const definition of definitions) {
      if (definition.draft === true || definition.enabled === false) continue;
      approveDefinition(definition, { userId: null, origin: "migration", autoStart: true });
      adopted++;
    }
    const now = Date.now();
    db.insert(appConfig)
      .values({ key: ADOPTED_KEY, value: new Date(now).toISOString(), updatedAt: now })
      .run();
  });
  return adopted;
}
