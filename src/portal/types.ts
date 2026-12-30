/**
 * Portal workflow launcher contract shared by the launcher registry and the
 * core extension that provides launchers (workflows). Alias-free so it can be
 * re-exported to extensions through `@ext/types`.
 *
 * @module
 */

import type { FormSpec } from "../../shared/forms";

/** A launcher as declared by its provider (a workflow with a `portal` trigger). */
export interface PortalLauncherDef {
  /** Workflow name (the launcher id). */
  name: string;
  /** Title shown in the portal. */
  title: string;
  /** Optional explanation shown above the form. */
  description: string | null;
  /** The form to fill in; may have no fields. */
  form: FormSpec;
  /** Role names that may use the launcher; empty = everyone holding `portal:start`. */
  roles: string[];
  /** Id of the operator account the run executes as; null when not bound. */
  runAsUserId: string | null;
}

/** Supplies launchers and starts them. Registered via `ctx.internal.portal`. */
export interface PortalLauncherProvider {
  /** Lists the currently available launchers (approved workflows with a `portal` trigger and automatic starts on). */
  list(): PortalLauncherDef[];
  /**
   * Starts a launcher.
   *
   * @param name - Launcher (workflow) name
   * @param payload - The trigger payload
   * @param initiatorUserId - Id of the account the run executes as (the checked `runAsUserId`)
   * @param runId - Id the run must use
   * @throws When the launcher no longer exists or the dispatch fails
   */
  start(name: string, payload: unknown, initiatorUserId: string, runId: string): Promise<void>;
  /**
   * Tells how far a run is.
   *
   * @param runId - The run
   * @returns Its state, or null when it does not exist
   */
  runState(runId: string): PortalRunState | null;
}

/** State of a run: `active` while it works or waits. */
export type PortalRunState = "active" | "completed" | "failed";

/** A message to the person who started a run from the portal. */
export interface PortalMessageInput {
  /** Markdown text. */
  body: string;
  /** Files of the work directory: paths, file objects, or lists of them (also as JSON text). */
  files: unknown[];
}

/** The portal operations available to core extensions via `ctx.internal.portal`. */
export interface PortalApi {
  /**
   * Registers the launcher provider (one at a time; a later registration replaces it).
   *
   * @returns A function that removes the registration (call it in `shutdown()`)
   */
  registerLauncherProvider(provider: PortalLauncherProvider): () => void;
  /**
   * Describes the account a portal-started run would execute as.
   *
   * @param userId - The bound run-as user id
   * @returns The username and whether the account is usable (exists, enabled, operator); null when it does not exist
   */
  describeRunAs(userId: string): { username: string; usable: boolean } | null;
  /**
   * Sends a message to the person who started a run from the portal.
   *
   * @returns False when the run was not started from the portal (nothing is sent)
   * @throws Error when the message is empty or too long, or a file cannot be shown
   */
  sendMessage(runId: string, message: PortalMessageInput): Promise<boolean>;
  /** Tells the portal that a run ended. Does nothing for runs that were not started there. */
  runChanged(runId: string): void;
  /** Deletes what the portal recorded about runs. Call it when the runs are deleted. */
  forgetRuns(runIds: readonly string[]): void;
}
