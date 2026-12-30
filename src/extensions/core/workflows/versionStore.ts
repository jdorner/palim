/**
 * Workflow Version Store - the definitions people approved and runs were
 * started with.
 *
 * A run is bound to one version for its whole life. Editing or deleting the
 * workflow file changes only runs started afterwards. {@link definitionOfRun}
 * is the only way to look up the definition of an existing run.
 *
 * @module
 */

import type { WorkflowVersionSummary } from "@shared/workflows";
import { and, desc, eq, inArray, isNull, max, notExists, sql } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { workflowRuns } from "./runSchema";
import type { DagWorkflowDefinition } from "./schemas";
import { workflowVersions } from "./versionSchema";

/** Module-level DB reference - set by {@link initVersionStore}. */
let db: BunSQLiteDatabase<Record<string, unknown>>;

/** How many parsed definitions are kept in memory. */
const CACHE_LIMIT = 200;

/** How a version was approved, see {@link WorkflowVersionSummary}. */
export type VersionOrigin = NonNullable<WorkflowVersionSummary["origin"]>;

/** A version as kept in memory. */
interface CachedVersion {
  number: number;
  definition: DagWorkflowDefinition;
}

/**
 * Parsed versions by version ID. What a run does with a version never changes,
 * so an entry stays valid until {@link markVersionApproved} updates its
 * description; the stable object keeps the topology memoized per definition.
 */
const cache = new Map<string, CachedVersion>();

/**
 * Initializes the version store with a database instance. Called by
 * `initDagRunStore`, because runs cannot be stored without their version.
 *
 * @param database - The shared Drizzle database instance
 */
export function initVersionStore(database: BunSQLiteDatabase<Record<string, unknown>>): void {
  db = database;
  cache.clear();
}

/**
 * Hashes the parts of a definition that affect a run. Leaves out the
 * description and the group (display only), and `draft` and `enabled`, which
 * decide whether a workflow starts and not what a run does.
 *
 * @param definition - The workflow definition
 * @returns The SHA-256 hash as hex
 */
export function definitionHash(definition: DagWorkflowDefinition): string {
  const { description: _description, group: _group, draft: _draft, enabled: _enabled, ...content } = definition;
  return new Bun.CryptoHasher("sha256").update(JSON.stringify(content)).digest("hex");
}

/**
 * Stores a definition as a version of its workflow, unless the same version
 * is already stored. A new version gets the workflow's next number, and older
 * versions nobody approved and no run uses are deleted.
 *
 * @param definition - The validated workflow definition
 * @returns The version's ID and number
 */
export function ensureVersion(definition: DagWorkflowDefinition): { id: string; number: number } {
  const hash = definitionHash(definition);
  const existing = db
    .select({ id: workflowVersions.id, number: workflowVersions.number })
    .from(workflowVersions)
    .where(and(eq(workflowVersions.workflowName, definition.name), eq(workflowVersions.hash, hash)))
    .get();
  if (existing) return existing;

  // No await between reading the last number and the insert, so no other run gets the same one.
  const last = db
    .select({ number: max(workflowVersions.number) })
    .from(workflowVersions)
    .where(eq(workflowVersions.workflowName, definition.name))
    .get();
  const version = { id: crypto.randomUUID(), number: (last?.number ?? 0) + 1 };
  db.insert(workflowVersions)
    .values({
      ...version,
      workflowName: definition.name,
      hash,
      definition: JSON.stringify(definition),
      createdAt: Date.now(),
    })
    .run();
  const versions = db
    .select({ id: workflowVersions.id })
    .from(workflowVersions)
    .where(eq(workflowVersions.workflowName, definition.name))
    .all();
  deleteUnusedVersions(versions.map(({ id }) => id));
  return version;
}

/** Reads a version, from memory when it was read before. */
function getVersion(versionId: string): CachedVersion | undefined {
  const cached = cache.get(versionId);
  if (cached) return cached;
  const row = db
    .select({ number: workflowVersions.number, definition: workflowVersions.definition })
    .from(workflowVersions)
    .where(eq(workflowVersions.id, versionId))
    .get();
  if (!row) return undefined;
  const version = { number: row.number, definition: JSON.parse(row.definition) as DagWorkflowDefinition };
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(versionId, version);
  return version;
}

/**
 * Reads the definition of a version.
 *
 * @param versionId - The version ID
 * @returns The definition (shared, do not change it), or undefined when there is no such version
 */
export function getVersionDefinition(versionId: string): DagWorkflowDefinition | undefined {
  return getVersion(versionId)?.definition;
}

/**
 * Returns the number of the version a run executes.
 *
 * @param run - The run
 * @returns The version number, or null for a run from before versions were stored
 */
export function versionNumberOfRun(run: { versionId: string | null }): number | null {
  return run.versionId === null ? null : (getVersion(run.versionId)?.number ?? null);
}

/**
 * Returns the definition a run executes: the version it was started with,
 * whatever the workflow file says now.
 *
 * @param run - The run
 * @param currentDefinition - Looks up a loaded workflow by name
 * @returns The definition, or undefined when it is not available
 */
export function definitionOfRun(
  run: { workflowName: string; versionId: string | null },
  currentDefinition: (name: string) => DagWorkflowDefinition | undefined,
): DagWorkflowDefinition | undefined {
  if (run.versionId !== null) return getVersionDefinition(run.versionId);
  // COMPAT(workflow-approval): runs started before versions were stored have no
  // version ID and follow the current file, as they always did.
  // Removable in a major release, once no such run is waiting or shown any more.
  // See OpenTodo "COMPAT(workflow-approval)".
  return currentDefinition(run.workflowName);
}

/**
 * Lists the stored versions of a workflow.
 *
 * @param workflowName - The workflow name
 * @returns The versions without their definitions, newest first
 */
export function listVersions(workflowName: string) {
  return db
    .select({
      id: workflowVersions.id,
      number: workflowVersions.number,
      createdAt: workflowVersions.createdAt,
      approvedAt: workflowVersions.approvedAt,
      approvedBy: workflowVersions.approvedBy,
      origin: workflowVersions.origin,
    })
    .from(workflowVersions)
    .where(eq(workflowVersions.workflowName, workflowName))
    .orderBy(desc(workflowVersions.number))
    .all();
}

/**
 * Finds a version of a workflow by its number.
 *
 * @param workflowName - The workflow name
 * @param number - The version number
 * @returns The version's ID and definition (shared, do not change it), or undefined
 */
export function findVersion(
  workflowName: string,
  number: number,
): { id: string; definition: DagWorkflowDefinition } | undefined {
  if (!Number.isInteger(number)) return undefined;
  const row = db
    .select({ id: workflowVersions.id })
    .from(workflowVersions)
    .where(and(eq(workflowVersions.workflowName, workflowName), eq(workflowVersions.number, number)))
    .get();
  const definition = row && getVersionDefinition(row.id);
  return definition && { id: row.id, definition };
}

/**
 * Tells whether a workflow has a version that does the same as a definition.
 *
 * @param definition - The definition, under the name of that workflow
 * @returns True when such a version is stored
 */
export function hasVersionWithContent(definition: DagWorkflowDefinition): boolean {
  const stored = db
    .select({ id: workflowVersions.id })
    .from(workflowVersions)
    .where(
      and(eq(workflowVersions.workflowName, definition.name), eq(workflowVersions.hash, definitionHash(definition))),
    )
    .get();
  return stored !== undefined;
}

/** The approval data of a version. */
export interface VersionInfo {
  number: number;
  hash: string;
  /** When it was approved last (epoch ms), or null. */
  approvedAt: number | null;
  /** How it was approved, or null. */
  origin: VersionOrigin | null;
}

/**
 * Reads a version's number, hash, and approval.
 *
 * @param versionId - The version ID
 * @returns The data, or undefined when there is no such version
 */
export function getVersionInfo(versionId: string): VersionInfo | undefined {
  return db
    .select({
      number: workflowVersions.number,
      hash: workflowVersions.hash,
      approvedAt: workflowVersions.approvedAt,
      origin: workflowVersions.origin,
    })
    .from(workflowVersions)
    .where(eq(workflowVersions.id, versionId))
    .get();
}

/**
 * Stores a definition as a version and records that it was approved. A version
 * stored before takes over the new description and group, which the hash leaves
 * out: the portal shows them.
 *
 * @param definition - The validated workflow definition
 * @param userId - Who approved it, or null
 * @param origin - How it was approved
 * @returns The version's ID and number
 */
export function markVersionApproved(
  definition: DagWorkflowDefinition,
  userId: string | null,
  origin: VersionOrigin,
): { id: string; number: number } {
  const version = ensureVersion(definition);
  db.update(workflowVersions)
    .set({ definition: JSON.stringify(definition), approvedBy: userId, approvedAt: Date.now(), origin })
    .where(eq(workflowVersions.id, version.id))
    .run();
  cache.delete(version.id);
  return version;
}

/**
 * Moves all versions and runs of a renamed workflow to its new name. The moved
 * versions keep their numbers. Versions the new name already has, from test
 * runs, are counted after them, or merged when they do the same. Call it in a
 * transaction.
 *
 * @param from - The earlier name
 * @param to - The new name
 */
export function moveHistory(from: string, to: string): void {
  const versionsOf = (name: string) =>
    db
      .select()
      .from(workflowVersions)
      .where(eq(workflowVersions.workflowName, name))
      .orderBy(workflowVersions.number)
      .all();
  const moved = versionsOf(from);
  const own = versionsOf(to);
  const last = moved.at(-1)?.number ?? 0;
  // Highest first: no two versions of a name may have the same number in between.
  for (const { id, number } of own.toReversed()) {
    db.update(workflowVersions)
      .set({ number: number + last })
      .where(eq(workflowVersions.id, id))
      .run();
  }
  for (const version of moved) {
    const definition: DagWorkflowDefinition = { ...JSON.parse(version.definition), name: to };
    const hash = definitionHash(definition);
    const same = own.find((v) => v.hash === hash);
    if (same) {
      db.update(workflowRuns).set({ versionId: version.id }).where(eq(workflowRuns.versionId, same.id)).run();
      db.delete(workflowVersions).where(eq(workflowVersions.id, same.id)).run();
    }
    db.update(workflowVersions)
      .set({ workflowName: to, hash, definition: JSON.stringify(definition) })
      .where(eq(workflowVersions.id, version.id))
      .run();
  }
  db.update(workflowRuns).set({ workflowName: to }).where(eq(workflowRuns.workflowName, from)).run();
  cache.clear();
}

/** Condition for versions no run uses. */
const unusedByRuns = () =>
  notExists(
    db.select({ id: workflowRuns.id }).from(workflowRuns).where(eq(workflowRuns.versionId, workflowVersions.id)),
  );

/**
 * Deletes all versions of a deleted workflow, the newest included. A version
 * that a run still uses stays without its approval.
 *
 * @param workflowName - The workflow name
 */
export function deleteVersionsOf(workflowName: string): void {
  const ofWorkflow = eq(workflowVersions.workflowName, workflowName);
  db.update(workflowVersions).set({ approvedBy: null, approvedAt: null, origin: null }).where(ofWorkflow).run();
  const deleted = db
    .delete(workflowVersions)
    .where(and(ofWorkflow, unusedByRuns()))
    .returning({ id: workflowVersions.id })
    .all();
  for (const { id } of deleted) cache.delete(id);
}

/**
 * Finds the newest version of every workflow that has any.
 *
 * @returns Version numbers by workflow name
 */
export function newestVersionNumbers(): Map<string, number> {
  const rows = db
    .select({ name: workflowVersions.workflowName, number: max(workflowVersions.number) })
    .from(workflowVersions)
    .groupBy(workflowVersions.workflowName)
    .all();
  return new Map(rows.flatMap(({ name, number }) => (number === null ? [] : [[name, number] as const])));
}

/**
 * Deletes those of the given versions that no run uses any more and nobody
 * approved. The newest version of a workflow always stays, so its number is
 * never given out again.
 *
 * @param versionIds - The candidate version IDs
 */
export function deleteUnusedVersions(versionIds: string[]): void {
  if (versionIds.length === 0) return;
  const deleted = db
    .delete(workflowVersions)
    .where(
      and(
        inArray(workflowVersions.id, versionIds),
        isNull(workflowVersions.approvedAt),
        sql`${workflowVersions.number} < (SELECT max(newest.number) FROM ${workflowVersions} AS newest WHERE newest.workflow_name = ${workflowVersions}.workflow_name)`,
        unusedByRuns(),
      ),
    )
    .returning({ id: workflowVersions.id })
    .all();
  for (const { id } of deleted) cache.delete(id);
}
