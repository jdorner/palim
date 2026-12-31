/**
 * Portal submission routes: what the caller started from the portal.
 *
 * Handles:
 * - `GET /api/portal/submissions` - the caller's submissions, newest first (`limit`, `cursor`)
 * - `GET /api/portal/submissions/:id` - one with its messages and the tasks waiting for the caller
 * - `GET /api/portal/submissions/:id/files/:fileId` - a file of a message (`download=1` for an
 *   attachment); 404 when it is gone, 409 when it changed since the message was sent
 *
 * Coarse access (`portal:start`) is enforced by the central authorization
 * table. Everyone, admins included, gets only their own submissions; others
 * answer 404 like missing ones.
 *
 * @module
 */

import { Type } from "@sinclair/typebox";
import type { ResolvedPrincipal } from "@src/auth";
import type { SubmissionViewer, SubmissionViews } from "@src/portal";
import { Elysia } from "elysia";
import { getPrincipal } from "../../auth";
import { canUseHitl, hitlViewerFor } from "../../portalEvents";
import { storedFileResponse } from "./fileResponse";

/** Page size when the caller names none. */
const DEFAULT_LIMIT = 30;

/** Largest page. */
const MAX_LIMIT = 100;

/** Describes a principal as a viewer of their submissions. */
function submissionViewerFor(principal: ResolvedPrincipal): SubmissionViewer {
  return { ...hitlViewerFor(principal), canAnswerTasks: canUseHitl(principal) };
}

/**
 * Creates the portal submission routes.
 *
 * @param getViews - Getter for the submission views (undefined when the server runs without a portal)
 * @returns Elysia plugin
 */
export function portalSubmissionRoutes(getViews: () => SubmissionViews | undefined) {
  const idParam = Type.String({ minLength: 1, maxLength: 64 });
  return new Elysia()
    .get(
      "/api/portal/submissions",
      ({ query, request, status }) => {
        const views = getViews();
        const principal = getPrincipal(request);
        if (!views) return status(503, { error: "Portal submissions unavailable" });
        if (!principal) return status(401, { error: "Unauthorized" });
        const limit = Math.min(Math.max(Number(query.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
        const page = views.list(submissionViewerFor(principal), { limit, cursor: query.cursor });
        return page ? status(200, page) : status(400, { error: "Invalid cursor" });
      },
      {
        query: Type.Object({
          limit: Type.Optional(Type.String({ pattern: "^[0-9]{1,3}$" })),
          cursor: Type.Optional(Type.String({ maxLength: 128 })),
        }),
      },
    )
    .get(
      "/api/portal/submissions/:id",
      ({ params, request, status }) => {
        const views = getViews();
        const principal = getPrincipal(request);
        if (!views) return status(503, { error: "Portal submissions unavailable" });
        if (!principal) return status(401, { error: "Unauthorized" });
        const submission = views.get(params.id, submissionViewerFor(principal));
        return submission ? status(200, { submission }) : status(404, { error: "Submission not found" });
      },
      { params: Type.Object({ id: idParam }) },
    )
    .get(
      "/api/portal/submissions/:id/files/:fileId",
      async ({ params, query, request, status }) => {
        const views = getViews();
        const principal = getPrincipal(request);
        if (!views) return status(503, { error: "Portal submissions unavailable" });
        if (!principal) return status(401, { error: "Unauthorized" });
        const read = await views.file(params.id, params.fileId, submissionViewerFor(principal));
        if (!read.ok) {
          return read.reason === "changed"
            ? status(409, { error: "The file changed since the message was sent" })
            : status(404, { error: "File not found" });
        }
        return storedFileResponse(read.file, read.bytes, query.download === "1");
      },
      {
        params: Type.Object({ id: idParam, fileId: idParam }),
        query: Type.Object({ download: Type.Optional(Type.String()) }),
      },
    );
}
