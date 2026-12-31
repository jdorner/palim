/**
 * Portal workflow launcher routes.
 *
 * Handles:
 * - `GET  /api/portal/workflows` - launchers (workflows with a `portal` trigger) the caller may start
 * - `POST /api/portal/workflows/:name/start` - start one with the data of its form
 *
 * Coarse access (`portal:start`) is enforced by the central authorization
 * table; visibility of individual launchers (roles) by the launcher registry,
 * which hides launchers the caller may not use (404, like a missing one).
 *
 * Files are uploaded beforehand (`./uploads.ts`) and passed to the run by
 * their work-dir-relative path, never inline.
 *
 * @module
 */

import { evaluateForm } from "@shared/forms";
import { PORTAL_FORM_CHANGED, type PortalWorkflowStartResult } from "@shared/portal";
import { Type } from "@sinclair/typebox";
import type { ResolvedPrincipal } from "@src/auth";
import {
  formHash,
  PortalLauncherError,
  type PortalLauncherRegistry,
  type PortalLauncherViewer,
  type PortalSubmissions,
  type PortalUploads,
} from "@src/portal";
import { mainLogger as log } from "@src/utils/logger";
import { Elysia } from "elysia";
import { getPrincipal } from "../../auth";

/** Dependencies of {@link portalWorkflowRoutes}. */
export interface PortalWorkflowRouteDeps {
  /** Getter for the launcher registry (undefined when the server runs without a portal). */
  getLaunchers: () => PortalLauncherRegistry | undefined;
  /** Getter for the upload store. */
  getUploads: () => PortalUploads | undefined;
  /** Getter for the submission records. */
  getSubmissions: () => PortalSubmissions | undefined;
}

/**
 * Builds the launcher viewer for a principal.
 *
 * @param principal - The authenticated principal
 * @returns The viewer
 */
export function launcherViewerFor(principal: ResolvedPrincipal): PortalLauncherViewer {
  return { userId: principal.user.id, roleNames: principal.user.roles, isAdmin: principal.isAdmin };
}

/** Ends the submission with a response instead of a run. */
class Refused extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(String(body.error));
  }
}

/** Builds the trigger payload of a run. */
function triggerPayload(data: Record<string, unknown>, principal: ResolvedPrincipal) {
  const { id, username, displayName } = principal.user;
  return {
    data,
    submittedBy: { id, username, displayName: displayName ?? null },
    submittedAt: new Date().toISOString(),
  };
}

/**
 * Creates the portal workflow launcher routes.
 *
 * @param deps - Launcher registry, uploads, and submissions
 * @returns Elysia plugin
 */
export function portalWorkflowRoutes({ getLaunchers, getUploads, getSubmissions }: PortalWorkflowRouteDeps) {
  return new Elysia()
    .get("/api/portal/workflows", ({ request, status }) => {
      const launchers = getLaunchers();
      const principal = getPrincipal(request);
      if (!launchers) return status(503, { error: "Portal workflows unavailable" });
      if (!principal) return status(401, { error: "Unauthorized" });
      return status(200, launchers.list(launcherViewerFor(principal)));
    })
    .post(
      "/api/portal/workflows/:name/start",
      async ({ params, body, request, status }) => {
        const launchers = getLaunchers();
        const uploads = getUploads();
        const submissions = getSubmissions();
        const principal = getPrincipal(request);
        if (!launchers || !uploads || !submissions) return status(503, { error: "Portal workflows unavailable" });
        if (!principal) return status(401, { error: "Unauthorized" });

        const def = launchers.get(params.name, launcherViewerFor(principal));
        if (!def) return status(404, { error: "Workflow not found" });
        const userId = principal.user.id;

        try {
          const { id: submissionId, runId } = await submissions.once(
            { userId, workflow: def.name, clientKey: body.clientKey },
            def.title,
            async (open) => {
              if (body.formHash !== formHash(def.form)) {
                throw new Refused(409, { error: "The form has changed", code: PORTAL_FORM_CHANGED });
              }
              // Empty fields come back as null, so `{{trigger.payload.data.<field>}}`
              // resolves (to "") instead of failing.
              const checked = evaluateForm(def.form, body.data);
              if (!checked.valid) throw new Refused(422, { error: "Invalid form data", details: checked.errors });
              const files = await uploads.resolve(userId, { kind: "workflow", id: def.name }, def.form, checked.data);
              if (!files.ok) throw new Refused(422, { error: "Invalid form data", details: files.errors });
              try {
                const newRunId = open();
                await launchers.start(def, triggerPayload(files.data, principal), newRunId);
                log.info(`Portal: ${principal.user.username} started workflow "${def.name}" (run ${newRunId})`);
              } catch (err) {
                await files.rollback();
                throw err;
              }
              await files.commit();
            },
          );
          return status(202, { runId, submissionId } satisfies PortalWorkflowStartResult);
        } catch (err) {
          if (err instanceof Refused) return status(err.status as 409, err.body);
          if (err instanceof PortalLauncherError) return status(err.status as 409, { error: err.message });
          log.error("Portal workflow start failed:", err);
          return status(500, { error: "Internal error" });
        }
      },
      {
        body: Type.Object({
          data: Type.Record(Type.String(), Type.Unknown()),
          formHash: Type.String({ maxLength: 64 }),
          clientKey: Type.String({ minLength: 8, maxLength: 64 }),
        }),
      },
    );
}
