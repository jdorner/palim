/**
 * Version routes: the history of a workflow, the definition of one version,
 * and going back to one.
 *
 * @module
 */

import path from "node:path";
import type { WorkflowVersionDetail, WorkflowVersionSummary, WorkflowWithoutFile } from "@shared/workflows";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { approveDefinition, getBinding, listBindings } from "../approvalStore";
import { loadSingleWorkflow } from "../dagLoader";
import * as dagRunStore from "../dagRunStore";
import { validateCfEdges, validateDag } from "../dagValidation";
import { type DagWorkflowDefinition, DagWorkflowDefinitionSchema, formatWorkflowDefinitionErrors } from "../schemas";
import { definitionHash, findVersion, getVersionInfo, listVersions, newestVersionNumbers } from "../versionStore";
import { TEST_RUN_PERMISSION, type WorkflowRouteDeps } from "./types";
import { fileChanged, findWorkflowFile, invalidBody, readSeenFile } from "./workflowFile";

/**
 * Body of `POST /:name/restore`: the version to go back to, and the hash of the
 * file the user saw, or `null` when they saw that there is no usable file.
 */
const RestoreSchema = Type.Object(
  { version: Type.Integer({ minimum: 1 }), hash: Type.Union([Type.String({ minLength: 1 }), Type.Null()]) },
  { additionalProperties: false },
);

/** Why a stored definition is no longer valid, e.g. because a step type changed since; null when it is. */
function whyInvalid(definition: DagWorkflowDefinition): string | null {
  if (!Value.Check(DagWorkflowDefinitionSchema, definition)) return formatWorkflowDefinitionErrors(definition);
  const errors = [...validateDag(definition), ...validateCfEdges(definition)];
  return errors.length > 0 ? errors.map((e) => e.message).join("; ") : null;
}

/** Picks a file name for a workflow without a file: its name, or a numbered one when another workflow has that file. */
async function freeFileName(workflowsDir: string, name: string): Promise<string> {
  let file = path.join(workflowsDir, `${name}.json5`);
  for (let i = 2; await Bun.file(file).exists(); i++) file = path.join(workflowsDir, `${name}-${i}.json5`);
  return file;
}

/**
 * Registers the version routes (`/meta/without-file`, `/:name/versions`,
 * `/:name/versions/:ref`, `/:name/restore`).
 *
 * @param deps - Shared extension state and services
 */
export function registerVersionsRoutes(deps: WorkflowRouteDeps): void {
  const { ctx, logger, store, loadErrors, workflowsDir, scheduleReload } = deps;

  /**
   * Workflows without a usable file that still have an approval, versions, or
   * runs. One whose file is only invalid is listed while an approved version
   * keeps it running; otherwise `/meta/load-errors` reports it.
   */
  ctx.routes.register("GET", "/meta/without-file", async () => {
    const newest = newestVersionNumbers();
    const runCounts = dagRunStore.countByWorkflowAndStatus();
    const approved = new Map(listBindings().map((b) => [b.workflowName, b.approvedVersionId]));
    // A renamed workflow shows its earlier name itself, on its page.
    const renamed = new Set(
      listBindings()
        .filter((b) => store.has(b.workflowName) || loadErrors.loadErrorFor(b.workflowName))
        .map((b) => b.renamedFrom),
    );
    const names = new Set([...newest.keys(), ...runCounts.keys(), ...approved.keys()]);
    const list = [...names].flatMap((name): WorkflowWithoutFile[] => {
      if (store.has(name) || renamed.has(name)) return [];
      const approvedId = approved.get(name) ?? null;
      const approvedNumber = approvedId === null ? undefined : getVersionInfo(approvedId)?.number;
      const invalidFile = loadErrors.loadErrorFor(name)?.file ?? null;
      if (invalidFile !== null && approvedNumber === undefined) return [];
      const runs = Object.values(runCounts.get(name) ?? {}).reduce((sum, count) => sum + count, 0);
      const version = approvedNumber ?? newest.get(name) ?? null;
      if (version === null && runs === 0) return [];
      return [{ name, version, approved: approvedNumber !== undefined, invalidFile, runs }];
    });
    return Response.json(list.sort((a, b) => a.name.localeCompare(b.name)));
  });

  /** The stored versions of a workflow, newest first. Names who approved them only to people who may approve. */
  ctx.routes.register("GET", "/:name/versions", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const versions = listVersions(name);
    if (versions.length === 0 && !store.has(name)) {
      return Response.json({ error: "Workflow not found" }, { status: 404 });
    }
    const { approvedVersionId } = getBinding(name);
    const maySeeNames = ctx.auth.requestHasPermission(reqCtx.request, TEST_RUN_PERMISSION);
    return Response.json(
      versions.map(
        ({ id, number, createdAt, approvedAt, approvedBy, origin }): WorkflowVersionSummary => ({
          number,
          createdAt,
          approvedAt,
          approvedBy: (maySeeNames && approvedBy && ctx.internal?.identity?.usernameOf(approvedBy)) || null,
          origin,
          current: id === approvedVersionId,
        }),
      ),
    );
  });

  /** One version's definition: `:ref` is its number, or `file` for the definition in the file. */
  ctx.routes.register("GET", "/:name/versions/:ref", async (reqCtx) => {
    const { name = "", ref = "" } = reqCtx.params as Record<string, string>;
    const definition = ref === "file" ? store.get(name) : findVersion(name, Number(ref))?.definition;
    if (!definition) return Response.json({ error: "Version not found" }, { status: 404 });
    const detail: WorkflowVersionDetail = { hash: definitionHash(definition), definition };
    return Response.json(detail);
  });

  /**
   * Goes back to a version: writes it to the file and approves it, as saving it
   * in the editor would. The switch for automatic starts stays as it is, and so
   * does the group. Creates the file again when it is gone.
   */
  ctx.routes.register("POST", "/:name/restore", async (reqCtx) => {
    const name = (reqCtx.params as Record<string, string>).name ?? "";
    const body = reqCtx.body;
    if (!Value.Check(RestoreSchema, body)) return invalidBody(RestoreSchema, body);

    const version = findVersion(name, body.version);
    if (!version) return Response.json({ error: "Version not found" }, { status: 404 });
    const invalid = whyInvalid(version.definition);
    if (invalid) {
      return Response.json({ error: `Version ${body.version} is no longer valid: ${invalid}` }, { status: 409 });
    }

    let file: string;
    let definition = version.definition;
    if (body.hash === null) {
      const existing = await findWorkflowFile(workflowsDir, name);
      if (existing && (await loadSingleWorkflow(existing, logger))) return fileChanged();
      const broken = loadErrors.loadErrorFor(name)?.file;
      file = existing ?? (broken ? path.join(workflowsDir, broken) : await freeFileName(workflowsDir, name));
    } else {
      const seen = await readSeenFile(workflowsDir, name, body.hash, logger);
      if (!seen) return fileChanged();
      file = seen.file;
      const { group: _group, ...rest } = version.definition;
      definition = seen.definition.group === undefined ? rest : { ...rest, group: seen.definition.group };
    }

    try {
      await Bun.write(file, JSON.stringify(definition, null, 2));
    } catch (err) {
      logger.error(`Failed to write workflow file "${file}":`, err);
      return Response.json({ error: "Failed to write workflow file" }, { status: 500 });
    }
    approveDefinition(definition, { userId: ctx.auth.requestUserId(reqCtx.request) ?? null, origin: "restore" });
    store.set(name, definition);
    logger.info(`Workflow "${name}" was restored to version ${body.version}`);
    scheduleReload(path.basename(file));
    ctx.messaging.broadcast({ type: "workflow_reload" });
    return Response.json({ ok: true, version: body.version });
  });
}
