/**
 * Portal launcher provider: offers the workflows with a `portal` trigger that
 * may start on their own, and starts their approved version.
 *
 * @module
 */

import type { PortalLauncherDef, PortalLauncherProvider } from "@ext/types";
import { FORM_VERSION, normalizeForm } from "@shared/forms";
import * as dagRunStore from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import type { StartSelection } from "./startSelection";

/**
 * Builds the launcher for a workflow, or null when it has another trigger type.
 *
 * @param wf - The workflow definition
 * @returns The launcher, or null
 */
export function toPortalLauncher(wf: DagWorkflowDefinition): PortalLauncherDef | null {
  if (wf.trigger.type !== "portal") return null;
  const config = wf.trigger.portal ?? {};
  return {
    name: wf.name,
    title: config.title?.trim() || wf.name,
    description: config.description?.trim() || wf.description?.trim() || null,
    form: normalizeForm(config.form) ?? { version: FORM_VERSION, schema: { type: "object", properties: {} } },
    roles: config.roles ?? [],
  };
}

/**
 * Creates the launcher provider.
 *
 * @param selection - Picks the workflows that may start on their own
 * @param dispatch - Starts a workflow run with the given id
 * @returns The provider
 */
export function createPortalLauncherProvider(
  selection: Pick<StartSelection, "autoStartable" | "forAutoStart">,
  dispatch: (wf: DagWorkflowDefinition, payload: unknown, runId: string) => Promise<unknown>,
): PortalLauncherProvider {
  return {
    list() {
      const launchers: PortalLauncherDef[] = [];
      for (const wf of selection.autoStartable()) {
        const launcher = toPortalLauncher(wf);
        if (launcher) launchers.push(launcher);
      }
      return launchers;
    },
    async start(name, payload, runId) {
      const wf = selection.forAutoStart(name);
      if (!wf || !toPortalLauncher(wf)) throw new Error(`Workflow "${name}" is not available in the portal`);
      await dispatch(wf, payload, runId);
    },
    runState(runId) {
      const status = dagRunStore.get(runId)?.status;
      if (!status) return null;
      return status === "completed" || status === "failed" ? status : "active";
    },
  };
}
