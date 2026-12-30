/**
 * Registers all HTTP routes of the workflows extension.
 *
 * @module
 */

import { registerDefinitionsRoutes } from "./definitions";
import { registerMetaRoutes } from "./meta";
import { registerRunsRoutes } from "./runs";
import { registerSignalsRoutes } from "./signals";
import type { WorkflowRouteDeps } from "./types";
import { registerVersionsRoutes } from "./versions";

export type { WorkflowRouteDeps } from "./types";

/**
 * Registers the metadata, definition, version, run, and signal routes.
 *
 * @param deps - Shared extension state and services
 */
export function registerWorkflowRoutes(deps: WorkflowRouteDeps): void {
  registerMetaRoutes(deps);
  registerDefinitionsRoutes(deps);
  registerVersionsRoutes(deps);
  registerRunsRoutes(deps);
  registerSignalsRoutes(deps);
}
