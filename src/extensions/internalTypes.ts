/**
 * Internal extension system types - used by the registry and context factory.
 * These are NOT part of the public extension author API.
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ExtensionUiPage, ExtensionUiPresenter } from "@shared/extensions";
import type { Locale, Messages } from "@shared/i18n";
import type { RegisteredConnectionType } from "@src/connections/typeRegistry";
import type { ManagedQueuePort } from "@src/queue";
import type {
  ConnectionUsageProvider,
  Extension,
  HttpMethod,
  RouteHandler,
  RouteOptions,
  StepTypeHandler,
  TriggerTypeDefinition,
} from "./types";

/** A route registered by an extension (includes the fully-qualified path). */
export interface RegisteredRoute {
  method: HttpMethod;
  /** Full path including the /ext/{extensionName}/ prefix. */
  fullPath: string;
  handler: RouteHandler;
  /** Optional route-level configuration (e.g. parse options). */
  options?: RouteOptions;
}

/** A custom workflow step type registered by an extension. */
export interface RegisteredStepType {
  /** The step type identifier (e.g. "excel"). */
  type: string;
  /** The handler that validates and executes steps of this type. */
  handler: StepTypeHandler;
  /** Name of the extension that registered this step type. */
  extensionName: string;
}

/** A workflow trigger type registered by an extension. */
export interface RegisteredTriggerType {
  /** The trigger type identifier (e.g. "extension-update"). */
  type: string;
  /** Label, payload schema, docs, and refs of the trigger type. */
  definition: TriggerTypeDefinition;
  /** Name of the extension that registered this trigger type. */
  extensionName: string;
}

/** A chat card type registered by an extension (`ctx.present.register`). */
export interface RegisteredPresentType {
  /** The full card type, `<extension>:<name>` (e.g. "datatables:table"). */
  type: string;
  /** Removes the type from the card type registry again. */
  unregister: () => void;
}

/** Runtime lifecycle state of a loaded extension. */
export type ExtensionState = "active" | "suspended";

/** Tracks everything a single loaded extension has registered. */
export interface LoadedExtension {
  extension: Extension;
  tools: AgentTool[];
  routes: RegisteredRoute[];
  queues: ManagedQueuePort[];
  /** Custom workflow step types registered by this extension. */
  stepTypes: RegisteredStepType[];
  /** Workflow trigger types registered by this extension. */
  triggerTypes: RegisteredTriggerType[];
  /** Connection types registered by this extension. */
  connectionTypes: RegisteredConnectionType[];
  /** Providers that report what of this extension uses a connection. */
  connectionUsageProviders: ConnectionUsageProvider[];
  /** Chat card types registered by this extension. */
  presentTypes: RegisteredPresentType[];
  /** Absolute path to the extension's index.ts module (used for reload). */
  modulePath?: string;
  /** Current lifecycle state. Active extensions have live registrations; suspended ones do not. */
  state: ExtensionState;
  /** Error message from the last failed initialization attempt, or null if healthy. */
  error?: string | null;
  /** Runtime warnings reported via `ctx.status.setWarnings()`, cleared on deactivation. */
  warnings?: string[];
  /** Compiled UI pages (module URLs or build errors), set on activation when the manifest declares pages. */
  uiPages?: ExtensionUiPage[];
  /** Compiled chat card renderers (module URLs or build errors), set on activation when the manifest declares presenters. */
  uiPresenters?: ExtensionUiPresenter[];
  /** UI translation catalogs from the extension's `locales/` directory, loaded on activation. */
  locales?: Partial<Record<Locale, Messages>>;
}
