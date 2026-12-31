/**
 * Portal upload routes.
 *
 * Files are uploaded one by one, before the answer that refers to them:
 * - `POST   /api/portal/workflows/:name/uploads` - a file for starting a workflow
 * - `DELETE /api/portal/workflows/:name/uploads/:uploadId` - discard it
 * - `POST   /api/portal/tasks/:id/uploads` - a file for answering a task
 * - `DELETE /api/portal/tasks/:id/uploads/:uploadId` - discard it
 *
 * `POST` takes a multipart form with `field` (the form field's key) and `file`.
 *
 * The routes live below their target so the central authorization table applies
 * the target's permission. Whether the caller may use this very workflow or
 * task is checked here, and answered with 404 like a missing one.
 *
 * @module
 */

import { type FormSpec, formFields, isFileField } from "@shared/forms";
import type { HitlService } from "@src/hitl";
import { type PortalLauncherRegistry, type PortalUploads, UploadError, type UploadTarget } from "@src/portal";
import { mainLogger as log } from "@src/utils/logger";
import { Elysia } from "elysia";
import { getPrincipal } from "../../auth";
import { hitlViewerFor } from "../../portalEvents";
import { launcherViewerFor } from "./workflows";

type Principal = NonNullable<ReturnType<typeof getPrincipal>>;
type Reply = (code: number, body: unknown) => unknown;

/** Dependencies of {@link portalUploadRoutes}. */
export interface PortalUploadRouteDeps {
  /** Getter for the upload store (undefined when the server runs without a portal). */
  getUploads: () => PortalUploads | undefined;
  /** Getter for the HITL service. */
  getService: () => HitlService | undefined;
  /** Getter for the launcher registry. */
  getLaunchers: () => PortalLauncherRegistry | undefined;
}

/**
 * Creates the portal upload routes.
 *
 * @param deps - Upload store, HITL service, and launcher registry
 * @returns Elysia plugin
 */
export function portalUploadRoutes({ getUploads, getService, getLaunchers }: PortalUploadRouteDeps) {
  /** The form the caller may fill in for a target, or null. */
  function formOf(target: UploadTarget, principal: Principal): FormSpec | null {
    if (target.kind === "workflow") {
      return getLaunchers()?.get(target.id, launcherViewerFor(principal))?.form ?? null;
    }
    const service = getService();
    const record = service?.getRecord(target.id);
    const task = record && service?.viewFor(record, hitlViewerFor(principal));
    return task?.canRespond ? task.form : null;
  }

  async function add(target: UploadTarget, request: Request, status: Reply) {
    const uploads = getUploads();
    const principal = getPrincipal(request);
    if (!uploads) return status(503, { error: "Portal uploads unavailable" });
    if (!principal) return status(401, { error: "Unauthorized" });
    const form = formOf(target, principal);
    if (!form) return status(404, { error: "Not found" });

    let body: Awaited<ReturnType<Request["formData"]>>;
    try {
      body = await request.formData();
    } catch {
      return status(400, { error: "Expected a multipart form" });
    }
    const field = formFields(form).find((f) => f.key === body.get("field"));
    if (!field || !isFileField(field)) return status(400, { error: "The form has no such file field" });
    const file = body.get("file");
    if (!(file instanceof Blob) || file.size === 0) return status(400, { error: "A file is required" });

    try {
      return status(201, await uploads.add(principal.user.id, target, field, file));
    } catch (err) {
      if (err instanceof UploadError) return status(err.status, { error: err.message });
      log.error("Portal upload failed:", err);
      return status(500, { error: "Internal error" });
    }
  }

  async function discard(target: UploadTarget, uploadId: string, request: Request, status: Reply) {
    const uploads = getUploads();
    const principal = getPrincipal(request);
    if (!uploads) return status(503, { error: "Portal uploads unavailable" });
    if (!principal) return status(401, { error: "Unauthorized" });
    const found = await uploads.discard(principal.user.id, target, uploadId);
    return found ? status(200, { ok: true }) : status(404, { error: "Not found" });
  }

  return new Elysia()
    .post(
      "/api/portal/workflows/:name/uploads",
      ({ params, request, status }) => add({ kind: "workflow", id: params.name }, request, status as Reply),
      { parse: "none" },
    )
    .delete("/api/portal/workflows/:name/uploads/:uploadId", ({ params, request, status }) =>
      discard({ kind: "workflow", id: params.name }, params.uploadId, request, status as Reply),
    )
    .post(
      "/api/portal/tasks/:id/uploads",
      ({ params, request, status }) => add({ kind: "task", id: params.id }, request, status as Reply),
      { parse: "none" },
    )
    .delete("/api/portal/tasks/:id/uploads/:uploadId", ({ params, request, status }) =>
      discard({ kind: "task", id: params.id }, params.uploadId, request, status as Reply),
    );
}
