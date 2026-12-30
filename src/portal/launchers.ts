/**
 * Portal workflow launcher registry: the bridge between the portal API (web
 * server) and the workflows extension, which provides the launchers. Decides
 * which launchers a viewer may see (roles).
 *
 * @module
 */

import type { FormSpec } from "@shared/forms";
import type { PortalWorkflow } from "@shared/portal";
import type { PortalLauncherDef, PortalLauncherProvider, PortalRunState } from "./types";

/** Error with an HTTP status, thrown by the registry. */
export class PortalLauncherError extends Error {
  /**
   * @param status - HTTP status for the response
   * @param message - Error message
   */
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "PortalLauncherError";
  }
}

/** The caller a launcher list or start is evaluated for. */
export interface PortalLauncherViewer {
  /** The caller's user id. */
  userId: string;
  /** The caller's role names. */
  roleNames: readonly string[];
  /** Admins see every launcher. */
  isAdmin: boolean;
}

/** The launcher registry. */
export interface PortalLauncherRegistry {
  /**
   * Registers the launcher provider, replacing any previous one.
   *
   * @returns A function that removes the registration
   */
  register(provider: PortalLauncherProvider): () => void;
  /**
   * Lists the launchers the viewer may use, sorted by title.
   *
   * @param viewer - The caller
   * @returns The launchers as wire objects
   */
  list(viewer: PortalLauncherViewer): PortalWorkflow[];
  /**
   * Returns a launcher the viewer may use.
   *
   * @param name - Launcher name
   * @param viewer - The caller
   * @returns The launcher, or null when it does not exist or is hidden from the viewer
   */
  get(name: string, viewer: PortalLauncherViewer): PortalLauncherDef | null;
  /**
   * Starts a launcher.
   *
   * @param def - The launcher (from {@link PortalLauncherRegistry.get})
   * @param payload - The trigger payload
   * @param runId - Id the run must use
   * @throws PortalLauncherError 503 without a provider
   */
  start(def: PortalLauncherDef, payload: unknown, runId: string): Promise<void>;
  /**
   * Tells how far a run is.
   *
   * @param runId - The run
   * @returns Its state (`active` while no provider can tell), or null when it does not exist
   */
  runState(runId: string): PortalRunState | null;
}

/**
 * Whether a viewer may use a launcher: admins always, otherwise when the
 * launcher has no role restriction or the viewer holds one of its roles.
 *
 * @param def - The launcher
 * @param viewer - The caller
 * @returns True when visible
 */
function canUseLauncher(def: PortalLauncherDef, viewer: PortalLauncherViewer): boolean {
  if (viewer.isAdmin || def.roles.length === 0) return true;
  return def.roles.some((role) => viewer.roleNames.includes(role));
}

/**
 * Identifies a form, to notice that it changed while someone filled it in.
 *
 * @param form - The form
 * @returns A short hash
 */
export function formHash(form: FormSpec): string {
  return Bun.hash(JSON.stringify(form)).toString(36);
}

/**
 * Converts a launcher to its wire shape (drops the roles).
 *
 * @param def - The launcher
 * @returns The wire object
 */
function toWire(def: PortalLauncherDef): PortalWorkflow {
  return {
    name: def.name,
    title: def.title,
    description: def.description,
    form: def.form,
    formHash: formHash(def.form),
  };
}

/**
 * Creates the launcher registry.
 *
 * @returns The registry
 */
export function createPortalLauncherRegistry(): PortalLauncherRegistry {
  let provider: PortalLauncherProvider | null = null;

  const visible = (viewer: PortalLauncherViewer) =>
    (provider?.list() ?? []).filter((def) => canUseLauncher(def, viewer));

  return {
    register(next) {
      provider = next;
      return () => {
        if (provider === next) provider = null;
      };
    },
    list(viewer) {
      return visible(viewer)
        .map(toWire)
        .sort((a, b) => a.title.localeCompare(b.title));
    },
    get(name, viewer) {
      return visible(viewer).find((def) => def.name === name) ?? null;
    },
    async start(def, payload, runId) {
      if (!provider) throw new PortalLauncherError(503, "Workflows are unavailable");
      await provider.start(def.name, payload, runId);
    },
    runState: (runId) => (provider ? provider.runState(runId) : "active"),
  };
}
