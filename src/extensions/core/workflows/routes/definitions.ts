/**
 * Workflow definition routes: list, detail, start a run, update, move to a
 * group, delete.
 *
 * @module
 */

import { unlink } from "node:fs/promises";
import path from "node:path";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { setTopLevelJson5Property } from "@src/utils/json5Edit";
import * as dagRunStore from "../dagRunStore";
import { validateCfEdges, validateDag } from "../dagValidation";
import { clearPortalRunAs, getPortalRunAs, setPortalRunAs } from "../portalRunAs";
import { asksForRunPayload } from "../runPayloadInput";
import {
  type DagWorkflowDefinition,
  DagWorkflowDefinitionSchema,
  formatWorkflowDefinitionErrors,
  WorkflowGroupSchema,
} from "../schemas";
import { fetchTriggerRefs, triggerRefMode } from "../triggerRefs";
import { versionNumberOfRun } from "../versionStore";
import { missingWorkflowMessage } from "../workflowFileIndex";
import type { WorkflowRouteDeps } from "./types";

/** How many of a workflow's newest runs the detail route lists. */
const RECENT_RUNS_LIMIT = 20;

/** Body of `PATCH /:name/group`: the new group, or `null` to ungroup. */
const GroupPatchSchema = Type.Object(
  { group: Type.Union([WorkflowGroupSchema, Type.Null()]) },
  { additionalProperties: false },
);

/** Top-level keys a newly added `group` member is placed after, in priority order. */
const GROUP_INSERT_AFTER = ["description", "name"];

/** Body of `PATCH /:name/draft`: `false` activates the workflow, `true` makes it a draft. */
const DraftPatchSchema = Type.Object({ draft: Type.Boolean() }, { additionalProperties: false });

/** Top-level keys a newly added `draft` member is placed after, in priority order. */
const DRAFT_INSERT_AFTER = ["enabled", "trigger", "group", "description", "name"];

/**
 * Sets or removes one top-level member of a workflow file, keeping its
 * comments and formatting. Falls back to rewriting the parsed file (losing
 * comments) when the text cannot be edited in place.
 *
 * @param targetFile - Absolute path of the workflow JSON5 file
 * @param key - Top-level key to set or remove
 * @param value - New value, or `undefined` to remove the member
 * @param insertAfter - Preferred preceding keys for a newly inserted member
 * @param logger - Logger for the fallback warning
 * @throws When the file cannot be read, parsed, or written
 */
async function writeTopLevelMember(
  targetFile: string,
  key: string,
  value: unknown,
  insertAfter: string[],
  logger: WorkflowRouteDeps["logger"],
): Promise<void> {
  const text = await Bun.file(targetFile).text();
  let next = setTopLevelJson5Property(text, key, value, insertAfter);
  if (next === null) {
    logger.warn(`Rewriting "${targetFile}" without its comments: in-place ${key} edit failed`);
    const parsed = Bun.JSON5.parse(text) as Record<string, unknown>;
    if (value === undefined) delete parsed[key];
    else parsed[key] = value;
    next = JSON.stringify(parsed, null, 2);
  }
  if (next !== text) await Bun.write(targetFile, next);
}

/**
 * Finds the JSON5 file in the workflows directory that defines a workflow.
 *
 * @param workflowsDir - Directory holding the workflow JSON5 files
 * @param name - Workflow name (the file's `name` field, not its file name)
 * @returns Absolute path of the file, or `null` if none defines the workflow
 */
async function findWorkflowFile(workflowsDir: string, name: string): Promise<string | null> {
  const glob = new Bun.Glob("*.json5");
  for (const entry of glob.scanSync({ cwd: workflowsDir, absolute: false })) {
    try {
      const content = await Bun.file(path.join(workflowsDir, entry)).text();
      const parsed = Bun.JSON5.parse(content) as Record<string, unknown>;
      if (parsed?.name === name) return path.join(workflowsDir, entry);
    } catch {
      // skip unreadable files
    }
  }
  return null;
}

/**
 * Registers the definition routes (`/`, `/:name`, `/:name/group`, `/run/:name`).
 *
 * @param deps - Shared extension state and services
 */
export function registerDefinitionsRoutes(deps: WorkflowRouteDeps): void {
  const { ctx, logger, store, loadErrors, workflowsDir, runs, scheduleReload, analyzeWorkflow } = deps;

  /**
   * The 404 for a workflow name that is not loaded. When a broken file explains
   * it, the error names the file and the reason, and `loadError` carries both.
   */
  function notFound(name: string | undefined): Response {
    const loadError = name ? loadErrors.loadErrorFor(name) : undefined;
    if (!loadError) return Response.json({ error: "Workflow not found" }, { status: 404 });
    return Response.json({ error: missingWorkflowMessage(name!, loadError), loadError }, { status: 404 });
  }

  ctx.routes.register("GET", "/", async (reqCtx) => {
    const triggerRefs = await fetchTriggerRefs(reqCtx.request, ctx.urls.origin, ctx.triggerTypes);
    // One GROUP BY over all runs; the run blobs are never read for the list.
    const runCounts = dagRunStore.countByWorkflowAndStatus();
    const list = await Promise.all(
      [...store.values()].map(async (w) => {
        const counts = runCounts.get(w.name) ?? {};
        const activeRuns = counts.running ?? 0;
        const waitingRuns = counts["waiting-signal"] ?? 0;
        const completedRuns = counts.completed ?? 0;
        const failedRuns = counts.failed ?? 0;

        // The list route ships only the warnings and the trigger's payload
        // schema (for the run dialog), computed exactly as the detail route does.
        const { outputSchemas, warnings } = await analyzeWorkflow(w, triggerRefs);

        return {
          name: w.name,
          description: w.description,
          group: w.group,
          trigger: w.trigger,
          stepCount: Object.keys(w.steps).length,
          enabled: w.enabled ?? true,
          draft: w.draft === true,
          steps: Object.entries(w.steps).map(([slug, s]) => ({ slug, type: s.type })),
          edges: w.edges,
          activeRuns,
          waitingRuns,
          completedRuns,
          failedRuns,
          warnings,
          asksForPayload: asksForRunPayload(w),
          triggerSchema: outputSchemas.trigger,
        };
      }),
    );
    return Response.json(list);
  });

  ctx.routes.register("GET", "/:name", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name;
    const wf = store.get(name ?? "");
    if (!wf) return notFound(name);

    // Build run summaries from the DAG Run Store (authoritative for DAG runs).
    // Run and step statuses are persisted directly, including "waiting-signal"
    // for a run/step paused on a waitFor node, so no display derivation is
    // needed here.
    const runs = dagRunStore.getRecentByWorkflowName(name!, RECENT_RUNS_LIMIT).map((run) => ({
      runId: run.id,
      version: versionNumberOfRun(run),
      status: run.status,
      startedAt: run.createdAt,
      completedAt: run.status === "completed" || run.status === "failed" ? run.updatedAt : undefined,
      steps: Object.entries(run.stepStatuses).map(([slug, status]) => ({
        slug,
        status,
        jobId: run.id,
      })),
    }));

    const triggerRefs = await fetchTriggerRefs(reqCtx.request, ctx.urls.origin, ctx.triggerTypes);
    const { outputSchemas, warnings } = await analyzeWorkflow(wf, triggerRefs);

    // The account portal-started runs execute as (shown read-only in the editor).
    const runAsUserId = wf.trigger.type === "portal" ? getPortalRunAs(wf.name) : null;
    const portalRunAs = runAsUserId ? (ctx.internal?.portal?.describeRunAs(runAsUserId) ?? null) : null;

    return Response.json({
      ...wf,
      runs,
      warnings,
      outputSchemas,
      portalRunAs,
      asksForPayload: asksForRunPayload(wf),
    });
  });

  ctx.routes.register("POST", "/run/:name", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name;
    const wf = store.get(name ?? "");
    if (!wf) return notFound(name);

    const payload = reqCtx.body ?? null;
    // Record the requester as the run's initiator so the run is owned by
    // (and its steps authorize as) them rather than being ownerless.
    const result = await runs.start(wf, payload, ctx.auth.requestUserId(reqCtx.request));
    return Response.json({ ok: true, workflowRunId: result.workflowRunId, jobIds: result.jobIds }, { status: 202 });
  });

  /**
   * Updates an existing workflow definition on disk and reloads the in-memory store.
   */
  ctx.routes.register("PUT", "/:name", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name;
    const body = reqCtx.body;

    // Validate body against DAG schema
    if (!Value.Check(DagWorkflowDefinitionSchema, body)) {
      return Response.json(
        { error: "Validation failed", details: formatWorkflowDefinitionErrors(body) },
        { status: 400 },
      );
    }

    const def = body as DagWorkflowDefinition;

    // Structural DAG validation
    const dagErrors = validateDag(def);
    const cfErrors = validateCfEdges(def);
    const structuralErrors = [...dagErrors, ...cfErrors];
    if (structuralErrors.length > 0) {
      return Response.json(
        { error: "DAG validation failed", details: structuralErrors.map((e) => e.message).join("; ") },
        { status: 400 },
      );
    }

    const triggerType = def.trigger.type;

    // Manual, portal, and ref-less extension triggers must not include a ref;
    // webhook, schedule, file watcher, and extension triggers with refs require
    // one. A type no active extension registers is saved as is (its extension
    // may be disabled for now) and reported as a warning.
    const refMode = triggerRefMode(triggerType, (type) => ctx.triggerTypes.get(type));
    if (refMode === "none" && def.trigger.ref) {
      return Response.json({ error: `Trigger type "${triggerType}" does not support a ref value` }, { status: 400 });
    }
    if (refMode === "required" && !def.trigger.ref) {
      return Response.json({ error: `Trigger type "${triggerType}" requires a ref value` }, { status: 400 });
    }
    if (triggerType !== "portal" && def.trigger.portal) {
      return Response.json({ error: "Only portal triggers support a portal configuration" }, { status: 400 });
    }

    // Reject a trigger ref that does not exist. A failed lookup (owning
    // extension disabled, unreachable, or access denied) cannot verify the ref,
    // so the save goes through, as the list and detail warnings treat it.
    if (refMode === "required" && def.trigger.ref) {
      const known = (await fetchTriggerRefs(reqCtx.request, ctx.urls.origin, ctx.triggerTypes))[triggerType];
      if (known && !known.includes(def.trigger.ref)) {
        return Response.json(
          { error: `Trigger ref "${def.trigger.ref}" does not exist for type "${def.trigger.type}"` },
          { status: 400 },
        );
      }
    }

    if (def.name !== name) {
      return Response.json({ error: "Name in body does not match URL parameter" }, { status: 400 });
    }

    if (!store.has(name!)) return notFound(name);

    const targetFile = await findWorkflowFile(workflowsDir, name!);
    if (!targetFile) return Response.json({ error: "Workflow not found" }, { status: 404 });

    try {
      await Bun.write(targetFile, JSON.stringify(def, null, 2));
      // Saving binds a portal workflow to the editor, like editing a webhook or
      // schedule makes the editor its owner: portal runs execute as them.
      const editorId = ctx.auth.requestUserId(reqCtx.request);
      if (triggerType === "portal" && editorId) setPortalRunAs(name!, editorId);
      else if (triggerType !== "portal") clearPortalRunAs(name!);
    } catch (err) {
      logger.error(`Failed to write workflow file "${targetFile}":`, err);
      return Response.json({ error: "Failed to write workflow file" }, { status: 500 });
    }

    store.set(def.name, def);
    scheduleReload(path.basename(targetFile));
    return Response.json({ ok: true });
  });

  /**
   * Moves a workflow to another group, or out of all groups with `null`.
   *
   * Changes only the `group` member of the JSON5 file and keeps its comments
   * and formatting. Unlike `PUT /:name` it neither re-validates the whole
   * definition (so broken workflows can be regrouped) nor re-binds a portal
   * workflow's run-as account to the caller.
   */
  ctx.routes.register("PATCH", "/:name/group", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const body = reqCtx.body;
    if (!Value.Check(GroupPatchSchema, body)) {
      const errors = [...Value.Errors(GroupPatchSchema, body)];
      return Response.json(
        { error: "Validation failed", details: errors.map((e) => `${e.path}: ${e.message}`).join(", ") },
        { status: 400 },
      );
    }
    const group = body.group ?? undefined;

    const wf = store.get(name);
    if (!wf) return notFound(name);
    const targetFile = await findWorkflowFile(workflowsDir, name);
    if (!targetFile) return Response.json({ error: "Workflow file not found on disk" }, { status: 404 });

    try {
      await writeTopLevelMember(targetFile, "group", group, GROUP_INSERT_AFTER, logger);
    } catch (err) {
      logger.error(`Failed to write workflow file "${targetFile}":`, err);
      return Response.json({ error: "Failed to write workflow file" }, { status: 500 });
    }

    const { group: _previous, ...rest } = wf;
    store.set(name, group === undefined ? rest : { ...rest, group });
    scheduleReload(path.basename(targetFile));
    return Response.json({ ok: true, group: group ?? null });
  });

  /**
   * Activates a draft (`{ draft: false }`) or turns a workflow back into one
   * (`{ draft: true }`).
   *
   * Like the group route it changes only the `draft` member of the JSON5 file
   * as it is on disk, so it never overwrites a newer definition with a stale
   * copy held by a client, keeps comments, does not re-validate, and leaves a
   * portal workflow's run-as binding alone.
   */
  ctx.routes.register("PATCH", "/:name/draft", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const body = reqCtx.body;
    if (!Value.Check(DraftPatchSchema, body)) {
      const errors = [...Value.Errors(DraftPatchSchema, body)];
      return Response.json(
        { error: "Validation failed", details: errors.map((e) => `${e.path}: ${e.message}`).join(", ") },
        { status: 400 },
      );
    }

    const wf = store.get(name);
    if (!wf) return notFound(name);
    const targetFile = await findWorkflowFile(workflowsDir, name);
    if (!targetFile) return Response.json({ error: "Workflow file not found on disk" }, { status: 404 });

    try {
      await writeTopLevelMember(targetFile, "draft", body.draft ? true : undefined, DRAFT_INSERT_AFTER, logger);
    } catch (err) {
      logger.error(`Failed to write workflow file "${targetFile}":`, err);
      return Response.json({ error: "Failed to write workflow file" }, { status: 500 });
    }

    const { draft: _previous, ...rest } = wf;
    store.set(name, body.draft ? { ...rest, draft: true } : rest);
    scheduleReload(path.basename(targetFile));
    return Response.json({ ok: true, draft: body.draft });
  });

  ctx.routes.register("DELETE", "/:name", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name;
    const wf = store.get(name ?? "");
    if (!wf) return notFound(name);

    const targetFile = await findWorkflowFile(workflowsDir, name!);

    if (!targetFile) return Response.json({ error: "Workflow file not found on disk" }, { status: 404 });

    await unlink(targetFile);
    store.delete(name!);
    clearPortalRunAs(name!);
    ctx.messaging.broadcast({ type: "workflow_deleted", workflowName: name! });
    logger.info(`Deleted workflow "${name}" (${targetFile})`);
    return Response.json({ ok: true });
  });
}
