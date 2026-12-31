/**
 * Portal API (`/api/portal/*`): the only business API portal accounts can
 * reach. Split per portal module: human tasks, workflow launchers, the uploads
 * of both, submissions, notification settings, and the shared event stream.
 *
 * @module
 */

import type { SubmissionViews } from "@src/portal";
import { Elysia } from "elysia";
import type { PortalEventHub } from "../../portalEvents";
import { portalEventRoutes } from "./events";
import { type PortalNotificationRouteDeps, portalNotificationRoutes } from "./notifications";
import { portalSubmissionRoutes } from "./submissions";
import { portalTaskRoutes } from "./tasks";
import { type PortalUploadRouteDeps, portalUploadRoutes } from "./uploads";
import { type PortalWorkflowRouteDeps, portalWorkflowRoutes } from "./workflows";

/** Dependencies of {@link portalRoutes}; the getters return undefined when the server runs without a portal. */
export interface PortalRouteDeps extends PortalWorkflowRouteDeps, PortalUploadRouteDeps, PortalNotificationRouteDeps {
  /** Getter for the portal event hub. */
  getHub: () => PortalEventHub | undefined;
  /** Getter for the submission views. */
  getSubmissionViews: () => SubmissionViews | undefined;
}

/**
 * Creates all portal routes.
 *
 * @param deps - The services behind the routes
 * @returns Elysia plugin
 */
export function portalRoutes(deps: PortalRouteDeps) {
  return new Elysia()
    .use(portalTaskRoutes(deps.getService))
    .use(portalWorkflowRoutes(deps))
    .use(portalUploadRoutes(deps))
    .use(portalSubmissionRoutes(deps.getSubmissionViews))
    .use(portalNotificationRoutes(deps))
    .use(portalEventRoutes(deps.getHub));
}
