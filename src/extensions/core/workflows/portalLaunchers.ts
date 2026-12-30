/**
 * Portal launcher provider: offers the workflows with a `portal` trigger that
 * may start on their own, in their approved version, and starts them as their
 * bound run-as account.
 *
 * @module
 */

import type { PortalLauncherDef, PortalLauncherProvider } from "@ext/types";
import { FORM_VERSION, normalizeForm } from "@shared/forms";
import * as dagRunStore from "./dagRunStore";
import { getPortalRunAs } from "./portalRunAs";
import type { DagWorkflowDefinition } from "./schemas";
import type { StartSelection } from "./startSelection";

/**
 * Builds the launcher for a workflow, or null when it has another trigger type.
 *
 * @param wf - The workflow definition
 * @param runAsUserId - The bound run-as user id (null when unbound)
 * @returns The launcher, or null
 */
export function toPortalLauncher(wf: DagWorkflowDefinition, runAsUserId: string | null): PortalLauncherDef | null {
  if (wf.trigger.type !== "portal") return null;
  const config = wf.trigger.portal ?? {};
  return {
    name: wf.name,
    title: config.title?.trim() || wf.name,
    description: config.description?.trim() || wf.description?.trim() || null,
    form: normalizeForm(config.form) ?? { version: FORM_VERSION, schema: { type: "object", properties: {} } },
    roles: config.roles ?? [],
    runAsUserId,
  };
}

/**
 * Creates the launcher provider.
 *
 * @param selection - Picks the workflows that may start on their own
 * @param dispatch - Starts a workflow run as the given initiator
 * @param runAsOf - Looks up a workflow's run-as binding (defaults to the `app_config` store)
 * @returns The provider
 */
export function createPortalLauncherProvider(
  selection: Pick<StartSelection, "autoStartable" | "forAutoStart">,
  dispatch: (wf: DagWorkflowDefinition, payload: unknown, initiatorUserId: string, runId: string) => Promise<unknown>,
  runAsOf: (workflowName: string) => string | null = getPortalRunAs,
): PortalLauncherProvider {
  return {
    list() {
      const launchers: PortalLauncherDef[] = [];
      for (const wf of selection.autoStartable()) {
        const launcher = toPortalLauncher(wf, runAsOf(wf.name));
        if (launcher) launchers.push(launcher);
      }
      return launchers;
    },
    async start(name, payload, initiatorUserId, runId) {
      const wf = selection.forAutoStart(name);
      if (!wf || !toPortalLauncher(wf, null)) throw new Error(`Workflow "${name}" is not available in the portal`);
      await dispatch(wf, payload, initiatorUserId, runId);
    },
    runState(runId) {
      const status = dagRunStore.get(runId)?.status;
      if (!status) return null;
      return status === "completed" || status === "failed" ? status : "active";
    },
  };
}

/**
 * Counts the portal workflows whose runs execute as a user (so deleting the
 * user is refused while they are still bound).
 *
 * @param store - Loaded workflow definitions
 * @param userId - The user id
 * @param runAsOf - Looks up a workflow's run-as binding
 * @returns The number of bound portal workflows
 */
export function countPortalWorkflowsRunAs(
  store: ReadonlyMap<string, DagWorkflowDefinition>,
  userId: string,
  runAsOf: (workflowName: string) => string | null = getPortalRunAs,
): number {
  let count = 0;
  for (const wf of store.values()) {
    if (wf.trigger.type === "portal" && runAsOf(wf.name) === userId) count++;
  }
  return count;
}
