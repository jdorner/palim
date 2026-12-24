/**
 * The portal as core extensions see it (`ctx.internal.portal`).
 *
 * @module
 */

import type { TaskFileSource } from "@src/hitl";
import type { PortalLauncherRegistry } from "./launchers";
import { sendPortalMessage } from "./messages";
import type { PortalSubmissions } from "./submissions";
import type { PortalApi } from "./types";

/**
 * Creates the portal operations for core extensions.
 *
 * @param deps - Launcher registry, submission records, and the files messages may show
 * @returns The operations
 */
export function createPortalApi(deps: {
  launchers: PortalLauncherRegistry;
  submissions: PortalSubmissions;
  files: TaskFileSource;
}): PortalApi {
  const { launchers, submissions } = deps;
  return {
    registerLauncherProvider: (provider) => launchers.register(provider),
    describeRunAs: (userId) => launchers.describeRunAs(userId),
    sendMessage: (runId, message) => sendPortalMessage(deps, runId, message),
    runChanged: (runId) => submissions.runChanged(runId),
    forgetRuns: (runIds) => submissions.forgetRuns(runIds),
  };
}
