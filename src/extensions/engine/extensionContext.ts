/**
 * ExtensionContext implementation - the scoped interface passed to each
 * extension during initialization, providing controlled access to the
 * core system's hook points (tools, routes, queues, events, config,
 * database, and agent execution).
 */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { RouteRegistry } from "@ext/types";
import type { Permission } from "@shared/auth";
import type { StepTypeInfo, TriggerTypeInfo } from "@shared/extensions";
import type { ModelIntent } from "@shared/models";
import { PRESENT_TYPE_PATTERN } from "@shared/present";
import type { WebSocketMessage } from "@shared/websocket";
import { type BuiltinStepType, isBuiltinStepType, isBuiltinTriggerType, TRIGGER_TYPE_PATTERN } from "@shared/workflows";
import type { IdentityApi } from "@src/auth/identityTypes";
import { publicBaseUrl, serverOrigin } from "@src/config";
import type { ConnectionService } from "@src/connections/service";
import {
  connectionTypeProblem,
  type RegisteredConnectionType,
  serializeConnectionType,
} from "@src/connections/typeRegistry";
import type { ConnectionTypeDefinition } from "@src/connections/types";
import type { HitlService, TaskNotifier } from "@src/hitl";
import type { PortalApi } from "@src/portal";
import { type PresentTypeDefinition, registerPresentType } from "@src/present/registry";
import type { JobInfo, JobProcessor, ManagedQueueOptions, ManagedQueuePort, QueueJob, QueueJobLogs } from "@src/queue";
import { ManagedQueue } from "@src/queue";
import type { SetSecretOptions } from "@src/secrets/types";
import type { SecretVault } from "@src/secrets/vault";
import type { SessionStorePort } from "@src/session";
import type { SkillEntry } from "@src/tools/sandbox";
import { createInternalFetch, resolveAmbientToken } from "@src/utils/fetch";
import type { TemplateVariableResolver } from "@src/variables";
import {
  registerDynamicDefaultProvider as registerDefaultProviderFn,
  registerDynamicItemProvider as registerProviderFn,
} from "@src/web/dynamicProviders";
import { requestHasPermission, requestIsAdmin, requestUserId, requestUsername } from "@src/web/triggerOwnership";
import type { FlowProducer } from "bunqueue/client";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import type {
  LoadedExtension,
  RegisteredPresentType,
  RegisteredRoute,
  RegisteredStepType,
  RegisteredTriggerType,
} from "../internalTypes";
import type {
  AgentEventContext,
  AgentProcessorResult,
  ConnectionUsageProvider,
  CoreQueueName,
  EventCallback,
  EventParam,
  EventType,
  ExtensionContext,
  ExternalExtensionsApi,
  HttpMethod,
  QueueEventName,
  RouteHandler,
  RouteOptions,
  RunAgentOptions,
  StepTypeHandler,
  TriggerFireOptions,
  TriggerTypeDefinition,
  WorkflowDispatchResult,
} from "../types";
import { createConfigResolver } from "./configResolver";
import type { EventBus } from "./eventBus";

const logger = createLogger("ExtensionContext");

/**
 * Built-in step types whose executor is registered through the step type
 * registry, and the core extension that registers it. No other extension may
 * register a built-in step type.
 */
const BUILTIN_STEP_HANDLER_OWNERS: Partial<Record<BuiltinStepType, string>> = { emit: "workflows" };

// ---------------------------------------------------------------------------
// Late-bound workflow dispatch function
// ---------------------------------------------------------------------------

/**
 * Module-level dispatch function set by the workflows core extension during
 * its initialization. Shared across all extension contexts via closure.
 */
let workflowDispatchFn: ((name: string, payload?: unknown) => Promise<WorkflowDispatchResult>) | undefined;

/**
 * Module-level workflow names accessor set by the workflows core extension
 * during its initialization. Shared across all extension contexts via closure.
 */
let workflowNamesFn: (() => string[]) | undefined;

/**
 * Registers the workflow dispatch implementation. Called once by the workflows
 * core extension during its `initialize()` phase.
 *
 * @param fn - The dispatch function that looks up a workflow by name and triggers a run
 */
export function setWorkflowDispatchFn(fn: (name: string, payload?: unknown) => Promise<WorkflowDispatchResult>): void {
  workflowDispatchFn = fn;
}

/**
 * Registers the workflow names accessor. Called once by the workflows core
 * extension during its `initialize()` phase.
 *
 * @param fn - Function returning the names of all currently loaded workflow definitions
 */
export function setWorkflowNamesFn(fn: () => string[]): void {
  workflowNamesFn = fn;
}

/** Starts the workflows of a trigger type (set by the workflows core extension). */
export type TriggerFireFn = (
  type: string,
  payload: unknown,
  options: TriggerFireOptions & { hasRefs: boolean },
) => Promise<WorkflowDispatchResult[]>;

/**
 * Module-level trigger fire function set by the workflows core extension
 * during its initialization, cleared on its shutdown.
 */
let triggerFireFn: TriggerFireFn | undefined;

/**
 * Registers (or, with `undefined`, removes) the implementation behind
 * `ctx.triggerTypes.fire()`. Called by the workflows core extension.
 *
 * @param fn - Starts the matching workflows of a trigger type, or undefined when the workflows extension stops
 */
export function setTriggerFireFn(fn: TriggerFireFn | undefined): void {
  triggerFireFn = fn;
}

/**
 * Dependencies injected from the registry so the context can wire into
 * the core system without owning those resources directly.
 *
 * Grouped by concern for readability. The top-level interface composes
 * these sub-groups into a single object passed to {@link createExtensionContext}.
 */

/** Identity and filesystem paths for this extension context. */
export interface ExtContextIdentity {
  /** The extension name this context is scoped to. */
  extensionName: string;
  /** Absolute path to the agent's working directory. */
  workDir: string;
  /** Absolute path to the data directory (databases, generated content). */
  dataDir: string;
  /** Absolute path to the extensions directory. */
  extensionsDir: string;
}

/** Tool and route registration surfaces. */
export interface ExtContextRegistration {
  /** Global set of tool names already claimed (core + other extensions). */
  toolNameSet: Set<string>;
  /** Global set of "METHOD:/full/path" strings to detect route collisions. */
  routeKeySet: Set<string>;
  /** Global set of step type names already claimed (for duplicate detection). */
  stepTypeNameSet: Set<string>;
  /** Global set of trigger type names already claimed (for duplicate detection). */
  triggerTypeNameSet: Set<string>;
  /** Global set of connection type names already claimed (for duplicate detection). */
  connectionTypeNameSet: Set<string>;
  /** Route registry for wiring routes directly into the HTTP server. */
  routeRegistry?: RouteRegistry;
}

/** Event bus and WebSocket broadcasting. */
export interface ExtContextEvents {
  /** The shared event bus instance. */
  eventBus: EventBus;
  /** Callback to broadcast a WebSocket message to all connected clients. */
  broadcastFn?: (message: WebSocketMessage) => void;
}

/** Agent execution and queue infrastructure. */
export interface ExtContextAgent {
  /**
   * Runs a sub-agent to completion. Core owns model, API key, and shell.
   * Extensions provide system prompt, tool names, skill names, etc.
   */
  runAgentFn: (job: QueueJob<unknown>, opts: RunAgentOptions) => Promise<AgentProcessorResult>;
  /** Lookup function for core (non-extension) managed queues by name. */
  getCoreQueueFn?: (name: CoreQueueName) => ManagedQueuePort | undefined;
  /** Returns all extension-registered queues. Called lazily since queues may be added after context creation. */
  getExtensionQueuesFn?: () => ManagedQueuePort[];
  /** Shared FlowProducer instance for creating job flows/chains. */
  flowProducer: FlowProducer;
}

/** Data layer: database, sessions, and push messaging. */
export interface ExtContextData {
  /** The shared Drizzle database instance. */
  database: BunSQLiteDatabase<Record<string, unknown>>;
  /** The shared session store instance. */
  sessionStore: SessionStorePort;
}

/** Skill resolution and management. */
export interface ExtContextSkills {
  /** Resolves a skill name to its entry. Called lazily at runtime. */
  resolveSkillFn?: (name: string) => SkillEntry | undefined;
  /** Callback to re-discover and re-load all skills from extension directories. */
  rescanSkillsFn?: () => Promise<void>;
  /** Returns skill names whose owning extension is enabled. */
  getSkillNamesFn?: () => string[];
}

/** Extension lifecycle and hot-loading. */
export interface ExtContextLifecycle {
  /** Checks whether the given extension is enabled. */
  isExtensionEnabledFn: (name: string) => boolean;
  /** Look up a registered step type handler by type name. */
  getStepHandlerFn?: (type: string) => StepTypeHandler | undefined;
  /** List read-only serialized metadata for all registered step types. */
  listStepTypesFn?: () => StepTypeInfo[];
  /** Look up a registered trigger type by name. */
  getTriggerTypeFn?: (type: string) => TriggerTypeDefinition | undefined;
  /** List serialized metadata for all registered trigger types. */
  listTriggerTypesFn?: () => TriggerTypeInfo[];
  /** Replaces the runtime warnings of the given extension. */
  setWarningsFn?: (name: string, warnings: string[]) => void;
}

/** Full dependency set for creating an extension context. */
export interface ExtensionContextDeps
  extends ExtContextIdentity,
    ExtContextRegistration,
    ExtContextEvents,
    ExtContextAgent,
    ExtContextData,
    ExtContextSkills,
    ExtContextLifecycle {
  /** The SQLite-backed encrypted secret vault (optional - replaces secretStore for extension secrets). */
  secretVault?: SecretVault;
  /**
   * The SQLite-backed plaintext variable store (optional). Exposed to core
   * extensions via `ctx.internal.variables` for workflow template resolution.
   */
  variableStore?: TemplateVariableResolver;
  /** The connection service (optional). Exposed to extensions via `ctx.connections` and `ctx.connectionTypes.list()`. */
  connectionService?: ConnectionService;
  /** The human task service (optional). Exposed to core extensions via `ctx.internal.hitl`. */
  hitlService?: HitlService;
  /** Notifies assignees about their tasks; set together with `hitlService`. Takes the channels of `ctx.internal.hitl`. */
  taskNotifier?: TaskNotifier;
  /** The portal operations (optional). Exposed to core extensions via `ctx.internal.portal`. */
  portalApi?: PortalApi;
  /** Operator account lookups and token minting (optional). Exposed to extensions via `ctx.internal.identity`. */
  identityApi?: IdentityApi;
  /** Registry view of loaded extensions (optional). Exposed to extensions via `ctx.internal.extensions`. */
  externalExtensionsApi?: ExternalExtensionsApi;
  /** The extension's settingsSchema (TypeBox TObject), if declared. */
  settingsSchema?: Record<string, unknown>;
}

/**
 * Creates an `ExtensionContext` for a single extension. All registrations
 * are tracked in the returned `LoadedExtension` record so the registry
 * can aggregate and clean up later.
 *
 * @param deps The dependencies to wire into the context
 * @returns The extension context and loaded extension metadata
 */
export function createExtensionContext(deps: ExtensionContextDeps): {
  context: ExtensionContext;
  loaded: Omit<LoadedExtension, "extension">;
} {
  const {
    extensionName,
    workDir,
    dataDir,
    extensionsDir,
    toolNameSet,
    routeKeySet,
    eventBus,
    broadcastFn,
    flowProducer,
    resolveSkillFn,
    database,
    getCoreQueueFn,
    getExtensionQueuesFn,
    runAgentFn,
    sessionStore,
    isExtensionEnabledFn,
    secretVault,
    variableStore,
    hitlService,
    taskNotifier,
    portalApi,
    identityApi,
    externalExtensionsApi,
    rescanSkillsFn,
    getSkillNamesFn,
    settingsSchema,
    routeRegistry,
    stepTypeNameSet,
    getStepHandlerFn,
    listStepTypesFn,
    triggerTypeNameSet,
    connectionTypeNameSet,
    connectionService,
    getTriggerTypeFn,
    listTriggerTypesFn,
    setWarningsFn,
  } = deps;

  const tools: AgentTool[] = [];
  const routes: RegisteredRoute[] = [];
  const queues: ManagedQueuePort[] = [];
  const stepTypes: RegisteredStepType[] = [];
  const triggerTypes: RegisteredTriggerType[] = [];
  const connectionTypes: RegisteredConnectionType[] = [];
  const connectionUsageProviders: ConnectionUsageProvider[] = [];
  const presentTypes: RegisteredPresentType[] = [];

  // -------------------------------------------------------------------------
  // Config resolution - delegated to the focused configResolver module.
  // -------------------------------------------------------------------------

  const configResolver = createConfigResolver({ extensionName, database, settingsSchema });
  const getConfig = configResolver.get;

  /**
   * Register an agent tool with the system.
   * Tools must have unique names within the global tool namespace.
   *
   * @param tool The tool to register
   * @throws If the tool name is already registered
   */
  function registerTool(tool: AgentTool): void {
    if (toolNameSet.has(tool.name)) {
      const msg = `Extension "${extensionName}": tool name "${tool.name}" conflicts with an existing tool`;
      logger.error(msg);
      throw new Error(msg);
    }
    toolNameSet.add(tool.name);
    tools.push(tool);
    logger.debug(`Extension "${extensionName}" registered tool "${tool.name}"`);
  }

  /**
   * Returns all registered tool names from the global tool name set.
   *
   * @returns Array of tool names
   */
  function getToolNames(): string[] {
    return [...toolNameSet];
  }

  /**
   * Returns skill names whose owning extension is enabled.
   *
   * @returns Array of skill names
   */
  function getSkillNames(): string[] {
    return getSkillNamesFn?.() ?? [];
  }

  /**
   * Register an HTTP route handler for this extension.
   * The full path will be prefixed with "/ext/{extensionName}/"
   *
   * @param method The HTTP method to handle
   * @param path The path to handle (leading slash optional)
   * @param handler The route handler function
   * @throws If the route path is already registered
   */
  function registerRoute(method: HttpMethod, path: string, handler: RouteHandler, options?: RouteOptions): void {
    const cleanPath = path.replace(/^\/+/, "");
    const fullPath = `/ext/${extensionName}/${cleanPath}`;
    const routeKey = `${method}:${fullPath}`;

    if (routeKeySet.has(routeKey)) {
      const msg = `Extension "${extensionName}": duplicate route ${method} ${fullPath}`;
      logger.error(msg);
      throw new Error(msg);
    }

    routeKeySet.add(routeKey);
    routes.push({ method, fullPath, handler, options });
    logger.debug(`Extension "${extensionName}" registered route ${method} ${fullPath}`);

    // Wire directly into the HTTP server
    if (routeRegistry) {
      routeRegistry.registerRoute(method, fullPath, handler, options);
    }
  }

  /**
   * Create a new queue with the given name and processor.
   * The queue will be automatically started and stopped with the agent.
   *
   * @param name The name of the queue
   * @param processor The processor function to handle jobs
   * @param opts Options to configure the queue
   * @returns The queue instance
   */
  function createQueue<T = unknown, R = unknown>(
    name: string,
    processor: JobProcessor<T, R>,
    opts?: ManagedQueueOptions,
  ): ManagedQueuePort<T> {
    const prefixedName = `${extensionName}:${name}`;
    const mq = new ManagedQueue<T, R>(prefixedName, processor, opts);
    queues.push(mq as ManagedQueuePort);
    logger.debug(`Extension "${extensionName}" created queue "${prefixedName}"`);
    return mq;
  }

  /**
   * Register a custom workflow step type handler.
   * Step type names must be globally unique (no two extensions can register the same type).
   *
   * @param type The step type identifier
   * @param handler The handler implementing validation and execution
   * @throws If the type name conflicts with a built-in or already-registered type
   */
  function registerStepType(type: string, handler: StepTypeHandler): void {
    if (isBuiltinStepType(type) && BUILTIN_STEP_HANDLER_OWNERS[type] !== extensionName) {
      const msg = `Extension "${extensionName}": step type "${type}" is a built-in type and cannot be overridden`;
      logger.error(msg);
      throw new Error(msg);
    }
    if (stepTypeNameSet.has(type)) {
      const msg = `Extension "${extensionName}": step type "${type}" conflicts with an already-registered type`;
      logger.error(msg);
      throw new Error(msg);
    }
    stepTypeNameSet.add(type);
    stepTypes.push({ type, handler, extensionName });
    logger.debug(`Extension "${extensionName}" registered step type "${type}"`);
  }

  /**
   * Look up a registered custom step type handler by type name.
   * Delegates to the registry-provided lookup function.
   *
   * @param type The step type identifier to look up
   * @returns The handler, or undefined if not found
   */
  function getStepHandler(type: string): StepTypeHandler | undefined {
    return getStepHandlerFn?.(type);
  }

  /**
   * List read-only serialized metadata for every custom workflow step type
   * registered by active extensions (including those from other extensions).
   *
   * Delegates to the registry-provided function. Returns serialized
   * {@link StepTypeInfo} objects (config/output schemas as plain JSON Schema),
   * never the live handler, so callers cannot mutate registry internals or
   * reach a handler's `execute`. Returns an empty array when the registry
   * function is not configured.
   *
   * Note: this does not include the engine's built-in control-flow/agent step
   * types, which are not registered through the step-type registry.
   *
   * @returns Serialized metadata for all registered step types
   */
  function listStepTypes(): StepTypeInfo[] {
    return listStepTypesFn?.() ?? [];
  }

  /**
   * Register a workflow trigger type. Names must be valid, globally unique,
   * and must not reuse a built-in trigger type.
   *
   * @param type The trigger type identifier
   * @param definition Label, payload schema, docs, and optional refs
   * @throws If the name is invalid, built-in, or already registered
   */
  function registerTriggerType(type: string, definition: TriggerTypeDefinition): void {
    const fail = (reason: string): never => {
      const msg = `Extension "${extensionName}": trigger type "${type}" ${reason}`;
      logger.error(msg);
      throw new Error(msg);
    };
    if (!new RegExp(TRIGGER_TYPE_PATTERN).test(type)) {
      fail("is not a valid name (lowercase letters, digits, and dashes, starting with a letter)");
    }
    if (isBuiltinTriggerType(type)) fail("is a built-in type and cannot be overridden");
    if (triggerTypeNameSet.has(type)) fail("conflicts with an already-registered type");
    if (typeof definition?.label !== "string" || definition.label.trim() === "") fail("needs a label");
    triggerTypeNameSet.add(type);
    triggerTypes.push({ type, definition, extensionName });
    logger.debug(`Extension "${extensionName}" registered trigger type "${type}"`);
  }

  /**
   * Register a connection type. Names must be valid, globally unique, and must
   * not reuse a core connection type.
   *
   * @param type The connection type identifier
   * @param definition Label, capabilities, fields, sign-in methods, and optional test
   * @throws If the name or definition is invalid, a core type, or already registered
   */
  function registerConnectionType(type: string, definition: ConnectionTypeDefinition): void {
    const problem = connectionTypeProblem(type, definition);
    const reason = problem ?? (connectionTypeNameSet.has(type) ? "conflicts with an already-registered type" : null);
    if (reason) {
      const msg = `Extension "${extensionName}": connection type "${type}" ${reason}`;
      logger.error(msg);
      throw new Error(msg);
    }
    connectionTypeNameSet.add(type);
    connectionTypes.push({ type, definition, extensionName });
    logger.debug(`Extension "${extensionName}" registered connection type "${type}"`);
  }

  /**
   * Register a chat card type under this extension's name (`<extension>:<name>`).
   *
   * @param name The type name within the extension (e.g. "table")
   * @param definition How the type is checked and summarized
   * @returns The full card type (e.g. "datatables:table")
   * @throws If the name is invalid or the type is already registered
   */
  function registerOwnPresentType(name: string, definition: PresentTypeDefinition): string {
    const type = `${extensionName}:${name}`;
    if (!/^[a-z][a-z0-9-]*$/.test(name) || !PRESENT_TYPE_PATTERN.test(type)) {
      const msg = `Extension "${extensionName}": card type "${name}" is not a valid name (lowercase letters, digits, and dashes, starting with a letter; at most 63 characters, as is the extension name)`;
      logger.error(msg);
      throw new Error(msg);
    }
    let unregister: () => void;
    try {
      unregister = registerPresentType(type, definition);
    } catch (err) {
      const msg = `Extension "${extensionName}": ${err instanceof Error ? err.message : String(err)}`;
      logger.error(msg);
      throw new Error(msg);
    }
    presentTypes.push({ type, unregister });
    logger.debug(`Extension "${extensionName}" registered card type "${type}"`);
    return type;
  }

  /**
   * Start the workflows of a trigger type this extension registered.
   *
   * @param type The trigger type identifier
   * @param payload The trigger payload
   * @param options Ref to match and run attribution
   * @returns The started runs
   * @throws If the type is not this extension's, a ref type is fired without a ref, or workflows are not running
   */
  async function fireTriggerType(
    type: string,
    payload: unknown,
    options: TriggerFireOptions = {},
  ): Promise<WorkflowDispatchResult[]> {
    const own = triggerTypes.find((tt) => tt.type === type);
    if (!own) throw new Error(`Extension "${extensionName}" has not registered trigger type "${type}"`);
    const hasRefs = typeof own.definition.refs === "function";
    if (hasRefs && !options.ref) throw new Error(`Trigger type "${type}" needs a ref to fire`);
    if (!triggerFireFn) throw new Error("Workflows extension not initialized");
    return triggerFireFn(type, payload, { ...options, hasRefs });
  }

  /**
   * Subscribe to agent events emitted on the event bus.
   *
   * @param eventType The event type to listen for
   * @param callback The callback to invoke
   */
  function on(eventType: EventType, callback: EventCallback | ((event: any) => void | Promise<void>)): void {
    eventBus.subscribe(extensionName, eventType, callback as EventCallback);
  }

  /**
   * Emit a domain event onto the shared event bus.
   *
   * @param event - The event to dispatch to all subscribers
   */
  function emitEvent(event: EventParam): void {
    eventBus.dispatch(event);
  }

  /**
   * Broadcast a WebSocket message to all connected frontend clients.
   *
   * @param message - The WebSocket message to broadcast
   */
  function broadcast(message: WebSocketMessage): void {
    if (broadcastFn) {
      broadcastFn(message);
    } else {
      logger.warn(`Extension "${extensionName}" called broadcast() but no broadcast function is configured`);
    }
  }

  /**
   * Send an event to this extension's open UI pages.
   *
   * @param event - Event name (1-64 characters)
   * @param data - JSON-serializable payload
   * @throws {Error} If the event name is empty or too long
   */
  function emitUiEvent(event: string, data?: unknown): void {
    if (typeof event !== "string" || event.length === 0 || event.length > 64) {
      throw new Error(`Extension "${extensionName}": ui.emit() event name must be 1-64 characters`);
    }
    broadcast({ type: "extension_ui_event", extension: extensionName, event, data });
  }

  /**
   * Submit a job to the core Agents queue.
   *
   * @param name - Job name/label
   * @param data - Job payload
   * @returns The created job ID
   */
  async function enqueueAgent(
    name: string,
    data: { context?: AgentEventContext; sessionId: string; intent?: ModelIntent },
  ): Promise<string> {
    const agentQueue = getCoreQueueFn?.("agents");
    if (!agentQueue) {
      throw new Error(`Extension "${extensionName}": core "agents" queue is not available`);
    }
    return agentQueue.add(name, data);
  }

  /**
   * Resolve a queue instance by name — checks core queues first, then extension queues.
   */
  function resolveQueue(queueName: string): ManagedQueuePort | undefined {
    // Try core queues first
    if (isCoreQueueName(queueName)) {
      return getCoreQueueFn?.(queueName);
    }
    // Try extension queues
    if (getExtensionQueuesFn) {
      return getExtensionQueuesFn().find((q) => q.name === queueName);
    }
    return undefined;
  }

  /** Type guard for core queue names. */
  function isCoreQueueName(name: string): name is CoreQueueName {
    return name === "agents" || name === "chat";
  }

  /**
   * Subscribe to events on any queue (core or extension).
   */
  function onQueueEvent(
    queueName: string,
    event: QueueEventName,
    callback: (data: { jobId: string; failedReason?: string; job: JobInfo | null }) => void,
  ): void {
    const queue = resolveQueue(queueName);
    if (!queue) {
      logger.warn(`Extension "${extensionName}": queue "${queueName}" not found for onQueueEvent`);
      return;
    }
    queue.onEvent(event, callback);
  }

  /**
   * Unsubscribe a previously registered event handler from any queue.
   */
  function offQueueEvent(
    queueName: string,
    event: QueueEventName,
    callback: (data: { jobId: string; failedReason?: string; job: JobInfo | null }) => void,
  ): void {
    const queue = resolveQueue(queueName);
    if (!queue) {
      logger.warn(`Extension "${extensionName}": queue "${queueName}" not found for offQueueEvent`);
      return;
    }
    queue.offEvent(event, callback);
  }

  /**
   * Read log entries from a job on any queue.
   */
  async function getJobLogs(queueName: string, jobId: string): Promise<QueueJobLogs> {
    const queue = resolveQueue(queueName);
    if (!queue) {
      return { logs: [], count: 0 };
    }
    return queue.getJobLogs(jobId);
  }

  /**
   * Get the shared FlowProducer instance for creating job flows/chains.
   */
  function getFlowProducer(): FlowProducer {
    return flowProducer;
  }

  /**
   * Get the names of all registered queues (core + extension).
   */
  function getAllQueueNames(): string[] {
    const names: string[] = [];
    // Core queues
    const coreNames: CoreQueueName[] = ["agents", "chat"];
    for (const name of coreNames) {
      if (getCoreQueueFn?.(name)) names.push(name);
    }
    // Extension queues
    if (getExtensionQueuesFn) {
      for (const q of getExtensionQueuesFn()) {
        names.push(q.name);
      }
    }
    return names;
  }

  /**
   * Resolve a skill name to its entry.
   */
  function resolveSkill(name: string): SkillEntry | undefined {
    return resolveSkillFn?.(name);
  }

  /**
   * Trigger a full re-discovery and re-loading of all skills from extension
   * directories. Use after writing new skill files at runtime.
   */
  async function rescanSkills(): Promise<void> {
    if (!rescanSkillsFn) {
      logger.warn(`Extension "${extensionName}" called skills.rescan() but no rescan function is configured`);
      return;
    }
    await rescanSkillsFn();
  }

  /**
   * Check whether this extension (or another named extension) is currently enabled.
   *
   * @param name - Optional extension name to query. Defaults to this extension.
   * @returns `true` if the target extension is enabled (or has no explicit setting)
   */
  function isEnabled(name?: string): boolean {
    return isExtensionEnabledFn(name ?? extensionName);
  }

  /**
   * Retrieve a secret value with scoped consumer identity.
   * Resolves exclusively from the SQLite-backed SecretVault when available.
   * Returns null with a warning when the vault is not configured.
   */
  async function getSecret(key: string): Promise<string | null> {
    if (!secretVault) {
      logger.warn(`Extension "${extensionName}" called getSecret() but vault is not configured`);
      return null;
    }
    const result = await secretVault.resolve(extensionName, key, `ext:${extensionName}`);
    return result.value;
  }

  /**
   * Resolve a secret by key across all scopes using a custom consumer identity.
   * Used by trusted core extensions (e.g. workflows) that resolve secrets
   * on behalf of other entities (e.g. workflow:{name}).
   * Returns null with a warning when the vault is not configured.
   */
  async function resolveSecretAs(key: string, consumer: string): Promise<string | null> {
    if (!secretVault) {
      logger.warn(`Extension "${extensionName}" called resolveAs() but vault is not configured`);
      return null;
    }
    const result = await secretVault.resolveByKey(key, consumer);
    return result.value;
  }

  /**
   * Resolve a global variable value for workflow template substitution.
   * Returns null when no variable store is configured or the key is absent.
   */
  function resolveVariable(key: string): string | null {
    if (!variableStore) {
      logger.warn(
        `Extension "${extensionName}" called internal.variables.resolve() but no variable store is configured`,
      );
      return null;
    }
    return variableStore.resolve(key);
  }

  /**
   * Report whether a global variable exists (used by the load-time validator).
   * Returns false when no variable store is configured.
   */
  function hasVariable(key: string): boolean {
    if (!variableStore) {
      return false;
    }
    return variableStore.has(key);
  }

  /**
   * Store a secret value with scoped consumer identity.
   * Writes to the SQLite-backed SecretVault when available.
   * Rejects the operation when the vault is not configured.
   */
  async function setSecret(key: string, value: string, opts?: SetSecretOptions): Promise<void> {
    if (!secretVault) {
      logger.warn(`Extension "${extensionName}" called setSecret() but vault is not configured`);
      throw new Error("Web secret storage is not available (no master key configured)");
    }
    await secretVault.bulkUpsert(extensionName, { [key]: value }, opts?.consumers);
  }

  /**
   * Delete a secret of this extension. Audited as a delete by this extension.
   * Rejects the operation when the vault is not configured.
   */
  async function deleteSecret(key: string): Promise<boolean> {
    if (!secretVault) {
      throw new Error("Web secret storage is not available (no master key configured)");
    }
    return secretVault.remove(extensionName, key, `ext:${extensionName}`);
  }

  /**
   * List the keys of this extension's secrets (no values, no decryption).
   * Returns an empty list when the vault is not configured.
   */
  async function listSecretKeys(): Promise<string[]> {
    return secretVault ? secretVault.listKeys(extensionName) : [];
  }

  /** Scoped logger for this extension. */
  const log = createLogger(`ext:${extensionName}`);

  // Subscribe to settings:changed events to invalidate the cache
  eventBus.subscribe(extensionName, "settings:changed", (event) => {
    if ("extensionName" in event && event.extensionName === extensionName) {
      configResolver.invalidateCache();
    }
  });

  const context: ExtensionContext = {
    log,
    paths: {
      work: workDir,
      data: dataDir,
      extensions: extensionsDir,
    },
    tools: {
      register: registerTool,
      names: getToolNames,
    },
    routes: {
      register: registerRoute,
    },
    auth: {
      requestUserId,
      requestUsername,
      requestIsAdmin,
      requestHasPermission: (request, permission) => requestHasPermission(request, permission as Permission),
    },
    queues: {
      create: createQueue,
      names: getAllQueueNames,
      onEvent: onQueueEvent,
      offEvent: offQueueEvent,
      getJobLogs,
      getFlowProducer,
    },
    events: {
      on,
      emit: emitEvent,
    },
    config: {
      get: getConfig,
    },
    secrets: {
      get: getSecret,
      set: setSecret,
      delete: deleteSecret,
      keys: listSecretKeys,
    },
    sessions: sessionStore,
    skills: {
      resolve: resolveSkill,
      names: getSkillNames,
      rescan: rescanSkills,
    },
    agent: {
      run: runAgentFn,
      enqueue: enqueueAgent,
    },
    messaging: {
      broadcast,
    },
    ui: {
      emit: emitUiEvent,
    },
    workflows: {
      async dispatch(name: string, payload?: unknown): Promise<WorkflowDispatchResult> {
        if (!workflowDispatchFn) {
          throw new Error("Workflows extension not initialized");
        }
        return workflowDispatchFn(name, payload);
      },
      names(): string[] {
        return workflowNamesFn ? workflowNamesFn() : [];
      },
    },
    db: database,
    fetch: createInternalFetch({
      tokenProvider: resolveAmbientToken,
      prefix: `/ext/${extensionName}`,
    }),
    urls: {
      origin: serverOrigin(),
      base: `${serverOrigin()}/ext/${extensionName}`,
      public: publicBaseUrl(),
    },
    isEnabled,
    stepTypes: {
      register: registerStepType,
      get: getStepHandler,
      list: listStepTypes,
    },
    triggerTypes: {
      register: registerTriggerType,
      get: (type) => getTriggerTypeFn?.(type),
      list: () => listTriggerTypesFn?.() ?? [],
      fire: fireTriggerType,
    },
    present: {
      register: registerOwnPresentType,
    },
    connectionTypes: {
      register: registerConnectionType,
      list: () => connectionService?.types.list().map(serializeConnectionType) ?? [],
    },
    connections: {
      list: () => connectionService?.list() ?? [],
      get: (name) => connectionService?.get(name) ?? null,
      resolve: (name, options) => {
        if (!connectionService) return Promise.reject(new Error("Connections not available"));
        return connectionService.resolve(name, options.consumer);
      },
      registerUsageProvider: (provider) => {
        connectionUsageProviders.push(provider);
      },
    },
    dynamicItems: {
      register: registerProviderFn,
      registerDefault: registerDefaultProviderFn,
      invalidate: () => broadcast({ type: "extension_schemas_changed", name: extensionName }),
    },
    status: {
      setWarnings(warnings: string[]): void {
        const normalized = [...new Set(warnings.map((w) => String(w).trim()).filter((w) => w.length > 0))];
        setWarningsFn?.(extensionName, normalized);
      },
    },
    internal: {
      secrets: {
        resolveAs: resolveSecretAs,
        canResolveAs: (key, consumer) => secretVault?.canResolveByKey(key, consumer) ?? false,
      },
      variables: {
        resolve: resolveVariable,
        has: hasVariable,
      },
      hitl: hitlService
        ? {
            prepareTaskForm: (form) => hitlService.prepareTaskForm(form),
            createTask: (input) => hitlService.createTask(input),
            cancelBySource: (kind, sourceId, reason) => hitlService.cancelBySource(kind, sourceId, reason),
            expireTask: (id) => hitlService.expireTask(id),
            listOpenBySource: (kind, sourceId) => hitlService.listOpenBySource(kind, sourceId),
            listBySource: (kind, sourceId) => hitlService.listBySource(kind, sourceId),
            listEvents: (taskId) => hitlService.listEvents(taskId),
            subscribe: (listener) => hitlService.subscribe(listener),
            registerSourceHandler: (kind, handler) => hitlService.registerSourceHandler(kind, handler),
            getRecord: (id) => hitlService.getRecord(id),
            describeUser: (id) => hitlService.describeUser(id),
            anyAssigneeCanAnswer: (task) => hitlService.anyAssigneeCanAnswer(task),
            listPeople: () => hitlService.listPeople(),
            registerChannel: (id, channel) => taskNotifier?.registerChannel(id, channel) ?? (() => {}),
            notificationChannels: () => taskNotifier?.channelLabels() ?? [],
          }
        : undefined,
      portal: portalApi,
      identity: identityApi,
      extensions: externalExtensionsApi,
    },
  };

  return {
    context,
    loaded: {
      tools,
      routes,
      queues,
      stepTypes,
      triggerTypes,
      connectionTypes,
      connectionUsageProviders,
      presentTypes,
      state: "active" as const,
    },
  };
}
