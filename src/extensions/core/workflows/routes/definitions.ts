/**
 * Workflow definition routes: list, detail, start a run, update, approve or
 * discard a changed file, switch automatic starts, move to a group, delete.
 *
 * @module
 */

import { unlink } from "node:fs/promises";
import path from "node:path";
import { type TSchema, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { setTopLevelJson5Property } from "@src/utils/json5Edit";
import { approveDefinition, describeApproval, forgetApproval, getBinding, setAutoStart } from "../approvalStore";
import { loadSingleWorkflow } from "../dagLoader";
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
import { definitionHash, getVersionDefinition, versionNumberOfRun } from "../versionStore";
import { missingWorkflowMessage } from "../workflowFileIndex";
import { NOT_APPROVED_ERROR, type WorkflowRouteDeps } from "./types";

/** How many of a workflow's newest runs the detail route lists. */
const RECENT_RUNS_LIMIT = 20;

/** Body of `PATCH /:name/group`: the new group, or `null` to ungroup. */
const GroupPatchSchema = Type.Object(
  { group: Type.Union([WorkflowGroupSchema, Type.Null()]) },
  { additionalProperties: false },
);

/** Top-level keys a newly added `group` member is placed after, in priority order. */
const GROUP_INSERT_AFTER = ["description", "name"];

/** Body of `PATCH /:name/auto-start`. */
const AutoStartPatchSchema = Type.Object({ autoStart: Type.Boolean() }, { additionalProperties: false });

/** Body of `POST /:name/approve`: the hash of the definition the user saw, and optionally the switch. */
const ApproveSchema = Type.Object(
  { hash: Type.String({ minLength: 1 }), autoStart: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
);

/** Body of `POST /:name/discard`: the hash of the definition the user saw. */
const DiscardSchema = Type.Object({ hash: Type.String({ minLength: 1 }) }, { additionalProperties: false });

/**
 * The 400 for a request body that does not match its schema.
 *
 * @param schema - The expected shape
 * @param body - The request body
 * @returns The response, naming what is wrong
 */
function invalidBody(schema: TSchema, body: unknown): Response {
  const details = [...Value.Errors(schema, body)].map((e) => `${e.path}: ${e.message}`).join(", ");
  return Response.json({ error: "Validation failed", details }, { status: 400 });
}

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
 * Registers the definition routes (`/`, `/:name`, `/:name/*`, `/run/:name`).
 *
 * @param deps - Shared extension state and services
 */
export function registerDefinitionsRoutes(deps: WorkflowRouteDeps): void {
  const { ctx, logger, store, selection, loadErrors, workflowsDir, runs, scheduleReload, analyzeWorkflow } = deps;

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
        const binding = getBinding(w.name);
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
          approval: describeApproval(w, binding),
          autoStart: binding.autoStart,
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
      testRun: run.testRun,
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

    const binding = getBinding(wf.name);
    return Response.json({
      ...wf,
      approval: describeApproval(wf, binding),
      autoStart: binding.autoStart,
      runs,
      warnings,
      outputSchemas,
      portalRunAs,
      asksForPayload: asksForRunPayload(wf),
    });
  });

  /**
   * Starts a run of the approved version. With `?workingCopy=true` it runs the
   * file instead (the chat agent trying its change): a test run without the
   * workflow's secrets and connections, unless the file is the approved version.
   */
  ctx.routes.register("POST", "/run/:name", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const workingCopy = new URL(reqCtx.request.url).searchParams.get("workingCopy") === "true";
    const selected = selection.forManualStart(name, workingCopy);
    if (!selected.ok) {
      if (selected.reason === "not_found") return notFound(name);
      return Response.json({ error: NOT_APPROVED_ERROR }, { status: 409 });
    }
    const { definition, testRun } = selected;

    const payload = reqCtx.body ?? null;
    // Record the requester as the run's initiator so the run is owned by
    // (and its steps authorize as) them rather than being ownerless.
    const result = await runs.start(definition, payload, ctx.auth.requestUserId(reqCtx.request), { testRun });
    return Response.json(
      { ok: true, workflowRunId: result.workflowRunId, jobIds: result.jobIds, testRun },
      { status: 202 },
    );
  });

  /**
   * Updates an existing workflow definition on disk and reloads the in-memory
   * store. The user has the definition in front of them, so saving approves it.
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

    // COMPAT(workflow-approval): files from before approvals may carry `enabled` and `draft`, which
    // no longer do anything; saving drops them.
    // Removable in a major release, together with both fields.
    // See OpenTodo "COMPAT(workflow-approval)".
    const { enabled: _enabled, draft: _draft, ...def } = body as DagWorkflowDefinition;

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

    approveDefinition(def, { userId: ctx.auth.requestUserId(reqCtx.request) ?? null, origin: "editor" });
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
    if (!Value.Check(GroupPatchSchema, body)) return invalidBody(GroupPatchSchema, body);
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
   * Reads the file a decision is about, straight from disk, so the decision
   * never rests on a copy the file watcher has not updated yet.
   *
   * @param name - The workflow name
   * @param hash - The hash of the definition the user saw
   * @returns The file and its definition, or null when the file holds another one by now
   */
  async function readSeenFile(
    name: string,
    hash: string,
  ): Promise<{ file: string; definition: DagWorkflowDefinition } | null> {
    const file = await findWorkflowFile(workflowsDir, name);
    const definition = file ? await loadSingleWorkflow(file, logger) : null;
    return file && definition && definitionHash(definition) === hash ? { file, definition } : null;
  }

  /** The 409 for a decision on a definition that is no longer the one in the file. */
  const fileChanged = () =>
    Response.json({ error: "The workflow file has changed in the meantime. Check it again." }, { status: 409 });

  /**
   * Approves the definition in the file: automatic and manual starts use it
   * from now on. Body: `hash`, the hash of the definition the user saw, and
   * optionally `autoStart` to set the switch as well.
   */
  ctx.routes.register("POST", "/:name/approve", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const body = reqCtx.body;
    if (!Value.Check(ApproveSchema, body)) return invalidBody(ApproveSchema, body);

    if (!store.has(name)) return notFound(name);
    const seen = await readSeenFile(name, body.hash);
    if (!seen) return fileChanged();

    const userId = ctx.auth.requestUserId(reqCtx.request) ?? null;
    const version = approveDefinition(seen.definition, { userId, origin: "file", autoStart: body.autoStart });
    store.set(name, seen.definition);
    logger.info(`Workflow "${name}" version ${version} was approved`);
    ctx.messaging.broadcast({ type: "workflow_reload" });
    return Response.json({ ok: true, version, autoStart: getBinding(name).autoStart });
  });

  /**
   * Discards a change nobody approved: writes the approved version back to the
   * file. Body: `hash` as for approving.
   */
  ctx.routes.register("POST", "/:name/discard", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const body = reqCtx.body;
    if (!Value.Check(DiscardSchema, body)) return invalidBody(DiscardSchema, body);

    if (!store.has(name)) return notFound(name);
    const { approvedVersionId } = getBinding(name);
    const approved = approvedVersionId === null ? undefined : getVersionDefinition(approvedVersionId);
    if (!approved) return Response.json({ error: NOT_APPROVED_ERROR }, { status: 409 });
    const seen = await readSeenFile(name, body.hash);
    if (!seen) return fileChanged();

    try {
      await Bun.write(seen.file, JSON.stringify(approved, null, 2));
    } catch (err) {
      logger.error(`Failed to write workflow file "${seen.file}":`, err);
      return Response.json({ error: "Failed to write workflow file" }, { status: 500 });
    }
    store.set(name, approved);
    logger.info(`The change to workflow "${name}" was discarded`);
    scheduleReload(path.basename(seen.file));
    return Response.json({ ok: true });
  });

  /**
   * Switches the automatic starts of a workflow (trigger, other workflows,
   * portal) on or off. Switching on needs an approved version.
   */
  ctx.routes.register("PATCH", "/:name/auto-start", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const body = reqCtx.body;
    if (!Value.Check(AutoStartPatchSchema, body)) return invalidBody(AutoStartPatchSchema, body);

    if (!store.has(name)) return notFound(name);
    if (body.autoStart && getBinding(name).approvedVersionId === null) {
      return Response.json({ error: NOT_APPROVED_ERROR }, { status: 409 });
    }
    setAutoStart(name, body.autoStart);
    logger.info(`Automatic starts of workflow "${name}" were turned ${body.autoStart ? "on" : "off"}`);
    ctx.messaging.broadcast({ type: "workflow_reload" });
    return Response.json({ ok: true, autoStart: body.autoStart });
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
    forgetApproval(name!);
    ctx.messaging.broadcast({ type: "workflow_deleted", workflowName: name! });
    logger.info(`Deleted workflow "${name}" (${targetFile})`);
    return Response.json({ ok: true });
  });
}
