/**
 * Portal API (`/api/portal/*`): the only business API portal accounts can
 * reach. Split per portal module: human tasks, workflow launchers, the uploads
 * of both, and the shared event stream.
 *
 * @module
 */

import { Elysia } from "elysia";
import type { PortalEventHub } from "../../portalEvents";
import { portalEventRoutes } from "./events";
import { portalTaskRoutes } from "./tasks";
import { type PortalUploadRouteDeps, portalUploadRoutes } from "./uploads";
import { type PortalWorkflowRouteDeps, portalWorkflowRoutes } from "./workflows";

/** Dependencies of {@link portalRoutes}; the getters return undefined when the portal is disabled. */
export interface PortalRouteDeps extends PortalWorkflowRouteDeps, PortalUploadRouteDeps {
  /** Getter for the portal event hub. */
  getHub: () => PortalEventHub | undefined;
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
    .use(portalEventRoutes(deps.getHub));
}
