/**
 * ExtensionRegistry - discovers, validates, loads, and manages the lifecycle
 * of all extensions. Central orchestrator for the extension system.
 */

import type { FSWatcher } from "node:fs";
import { existsSync, watch as fsWatch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ExtensionInfo, StepTypeInfo } from "@shared/extensions";
import { FALLBACK_LOCALE, type Locale } from "@shared/i18n";
import type { WebSocketMessage } from "@shared/websocket";
import type { AuthResolver, UserStore } from "@src/auth";
import { createIdentityApi } from "@src/auth/identityApi";
import { PROJECT_DIR } from "@src/config";
import type { ConnectionService } from "@src/connections/service";
import type { RegisteredConnectionType } from "@src/connections/typeRegistry";
import { getDb, schema } from "@src/db";
import type { HitlService, TaskNotifier } from "@src/hitl";
import type { PortalApi } from "@src/portal";
import type { ManagedQueuePort, QueueJob } from "@src/queue";
import type { SecretVault } from "@src/secrets/vault";
import type { SessionStorePort } from "@src/session";
import {
  discoverExtensionSkills,
  discoverSkills as discoverSkillsFn,
  loadSkillScripts as loadSkillScriptsFn,
} from "@src/skills/loader";
import type { SkillEntry } from "@src/tools/sandbox";
import type { TemplateVariableResolver } from "@src/variables";
import { FlowProducer } from "bunqueue/client";
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import createLogger from "logging";
import type { LoadedExtension, RegisteredStepType, RegisteredTriggerType } from "../internalTypes";
import type {
  AgentProcessorResult,
  ConnectionUsageProvider,
  CoreQueueName,
  Extension,
  ExternalExtensionsApi,
  ExternalFolderStatus,
  RouteRegistry,
  RunAgentOptions,
} from "../types";
import { resolveDependencyOrder } from "./dependencyResolver";
import {
  discoverExtensions as discoverExtensionsFn,
  getDiscoveredModulePath,
  validateExtension as validateExtensionFn,
} from "./discovery";
import { EventBus } from "./eventBus";
import type { ExtensionContextDeps } from "./extensionContext";
import { ExternalDependencyResolver } from "./externalDependencyResolver";
import {
  type ActivationDeps,
  activateExtension,
  type BuiltExtensionUi,
  cleanupRegistrations,
  deactivateExtension,
  type LifecycleState,
  type LoadedEntry,
} from "./lifecycle";
import { type ExtensionLocales, loadExtensionLocales } from "./localeLoader";
import { serializeStepTypes } from "./stepTypeSerialization";
import { serializeTriggerTypes } from "./triggerTypeSerialization";
import { buildExtensionUi, removeExtensionUi } from "./uiBuilder";

const logger = createLogger("ExtensionRegistry");

/**
 * Dependencies passed to {@link ExtensionRegistry.initializeAll} once all
 * subsystems are ready. Replaces the old lazy-getter pattern with explicit
 * pass-at-init semantics - no mutable state, no temporal coupling.
 */
export interface RegistryInitDeps {
  /** Route registration surface for wiring extension routes (wraps the Elysia app internally). */
  routeRegistry: RouteRegistry;
  /** Broadcast a WebSocket message to all connected clients. */
  broadcastFn: (message: WebSocketMessage) => void;
  /** Callback invoked when an extension creates a queue during loading. */
  onQueueCreated?: (queue: ManagedQueuePort) => void;
  /** The shared Drizzle database instance. */
  database: BunSQLiteDatabase<Record<string, unknown>>;
  /** Runs a sub-agent to completion. */
  runAgentFn: (job: QueueJob<unknown>, opts: RunAgentOptions) => Promise<AgentProcessorResult>;
  /** The shared session store instance. */
  sessionStore: SessionStorePort;
  /** The SQLite-backed encrypted secret vault (optional - disabled when no master key is configured). */
  secretVault?: SecretVault;
  /** The SQLite-backed plaintext variable store (optional - always available in practice, no master key needed). */
  variableStore?: TemplateVariableResolver;
  /** The connection service (optional in tests). Exposed to extensions via `ctx.connections`. */
  connectionService?: ConnectionService;
  /** The human task service (optional in tests). */
  hitlService?: HitlService;
  /** Notifies assignees about their tasks (set together with `hitlService`). */
  taskNotifier?: TaskNotifier;
  /** The portal workflow launcher registry (absent when the portal is disabled). */
  portalApi?: PortalApi;
  /** The authentication service resolving tokens to principals (optional in tests). */
  authService?: AuthResolver;
  /** The user store for account/role lookups (optional in tests). */
  userStore?: UserStore;
}

export interface ExtensionRegistryConfig {
  /** Directories to scan for extensions. The first entry is treated as the primary (built-in) directory. */
  extensionDirs: string[];
  workDir: string;
  /** Absolute path to the data directory (databases, generated content). */
  dataDir: string;
  /** Optional lookup function for core (non-extension) managed queues by name. */
  getCoreQueueFn?: (name: CoreQueueName) => ManagedQueuePort | undefined;
  /** Optional callback invoked when the skill map changes at runtime. */
  onSkillMapChanged?: () => void;
}

export class ExtensionRegistry {
  /** All extension directories to scan. First entry is the primary (built-in) directory. */
  private readonly extensionDirs: string[];
  private readonly workDir: string;
  private readonly dataDir: string;
  private readonly eventBus = new EventBus();

  private readonly getCoreQueueFn?: (name: CoreQueueName) => ManagedQueuePort | undefined;
  private readonly onSkillMapChanged?: () => void;

  /** Shared FlowProducer instance for creating job flows/chains. */
  private readonly flowProducer: FlowProducer;

  /** Resolved init deps - set once by {@link initializeAll}. */
  private initDeps?: RegistryInitDeps;

  /** Ordered list of loaded extensions (initialization order). */
  private loaded: Array<{ name: string } & LoadedExtension> = [];

  /** Global tool name set - prevents duplicates across extensions and core. */
  private readonly toolNameSet = new Set<string>();

  /** Global route key set - "METHOD:/full/path" */
  private readonly routeKeySet = new Set<string>();

  /** Global step type name set - prevents duplicates across extensions. */
  private readonly stepTypeNameSet = new Set<string>();
  private readonly triggerTypeNameSet = new Set<string>();
  private readonly connectionTypeNameSet = new Set<string>();

  /** Skill name -> SkillEntry map, populated during discovery. */
  private readonly skillMap = new Map<string, SkillEntry>();

  /** File watchers for hot-reloading skills when extensions change. One per directory. */
  private skillWatchers: Array<{ handle: FSWatcher; dir: string }> = [];

  /** Debounce timer for skill map re-scans. */
  private skillWatcherTimer: ReturnType<typeof setTimeout> | null = null;

  /** Extension names to skip during initialization (failed dependency resolution). */
  private skipExtensionNames = new Set<string>();

  /** Import counter for cache-busting module URLs in {@link loadOne}. */
  private importCounter = 0;

  /** Last failed {@link loadOne} attempt per extension directory (cleared on success). */
  private readonly loadFailures = new Map<string, { reason: string; at: number }>();

  /** Registry view handed to extensions as `ctx.internal.extensions`. */
  private readonly externalExtensionsApi: ExternalExtensionsApi;

  /** Reconciles one external extension folder (set by the directory watcher's owner). */
  private externalSyncFn?: (folder: string) => Promise<void>;

  constructor(config: ExtensionRegistryConfig) {
    this.extensionDirs = config.extensionDirs;
    this.workDir = config.workDir;
    this.dataDir = config.dataDir;
    this.getCoreQueueFn = config.getCoreQueueFn;
    this.onSkillMapChanged = config.onSkillMapChanged;
    this.flowProducer = new FlowProducer({ embedded: true });
    this.externalExtensionsApi = {
      externalDir: this.extensionDirs[1] ?? "",
      list: () =>
        this.getLoadedExtensionInfo().map((info) => {
          const entry = this.loaded.find((l) => l.name === info.name);
          return {
            name: info.name,
            version: info.version,
            source: info.source,
            dir: entry?.modulePath ? dirname(entry.modulePath) : null,
            state: entry?.state ?? "suspended",
            enabled: info.enabled,
            error: info.error,
          };
        }),
      lastLoadFailure: (dir) => this.loadFailures.get(resolve(dir)) ?? null,
      sync: async (folder) => {
        const since = Date.now();
        await this.externalSyncFn?.(folder);
        return this.externalFolderStatus(folder, since);
      },
    };
  }

  /**
   * Returns the manifest name of the extension loaded from a directory.
   *
   * @param dir - Extension directory
   * @returns The manifest name, or null when nothing is loaded from there
   */
  loadedNameForDir(dir: string): string | null {
    const target = resolve(dir);
    return this.loaded.find((l) => l.modulePath && resolve(dirname(l.modulePath)) === target)?.name ?? null;
  }

  /**
   * Reports what is loaded from one folder of the external directory.
   *
   * @param folder - Folder name below the external directory
   * @param since - Load failures recorded before this time (epoch ms) are ignored
   * @returns The folder's state
   */
  private externalFolderStatus(folder: string, since: number): ExternalFolderStatus {
    const dir = resolve(this.externalExtensionsApi.externalDir, folder);
    const entry = this.loaded.find((l) => l.modulePath && resolve(dirname(l.modulePath)) === dir);
    if (entry) {
      const { name, version } = entry.extension.manifest;
      if (entry.state === "active") return { status: "active", name, version };
      return { status: "suspended", name, version, enabled: this.isExtensionEnabled(name), error: entry.error ?? null };
    }
    // A failure only describes the folder while its entry point is still there: a
    // retry that was already running when the folder was moved out may record one
    // after `since`, but nothing is loaded from a missing folder.
    const failure = this.loadFailures.get(dir);
    if (failure && failure.at >= since && existsSync(join(dir, "index.ts"))) {
      return { status: "failed", error: failure.reason };
    }
    return { status: "unloaded" };
  }

  /** The built-in extensions directory - used by the skill watcher and exposed to extensions. */
  private get builtinExtensionsDir(): string {
    return this.extensionDirs[0]!;
  }

  /**
   * Sets the function behind `ctx.internal.extensions.sync()`, normally the
   * external directory watcher's `ExtensionWatcher.requestSync()`.
   *
   * @param fn - Reconciles one folder of the external extensions directory, resolving once processed
   */
  setExternalSync(fn: (folder: string) => Promise<void>): void {
    this.externalSyncFn = fn;
  }

  /**
   * Sets the list of extension names to skip during initialization.
   * Used to exclude extensions whose external dependency resolution failed.
   *
   * @param names - Extension names (from package.json or directory basename) to skip.
   */
  setSkipExtensions(names: Set<string>): void {
    this.skipExtensionNames = names;
  }

  /**
   * Returns the set of extension names discovered from the built-in directory.
   * Used to prevent unloading built-in extensions at runtime.
   */
  private getBuiltinExtensionNames(): ReadonlySet<string> {
    const names = new Set<string>();
    const patterns = ["*/index.ts", "core/*/index.ts"];
    try {
      for (const pattern of patterns) {
        const glob = new Bun.Glob(pattern);
        for (const entry of glob.scanSync({ cwd: this.builtinExtensionsDir, absolute: false })) {
          const parts = entry.split("/");
          // For "core/scheduler/index.ts" -> "scheduler", for "steering/index.ts" -> "steering"
          const extName = parts.length === 3 ? parts[1]! : parts[0]!;
          names.add(extName);
        }
      }
    } catch {
      // Directory not readable - return empty set
    }
    return names;
  }

  /**
   * Register core tool names so extensions can't collide with them.
   */
  registerCoreTools(tools: AgentTool[]): void {
    for (const tool of tools) {
      this.toolNameSet.add(tool.name);
    }
  }

  /** Returns the shared event bus for wiring events. */
  getEventBus(): EventBus {
    return this.eventBus;
  }

  /**
   * Resolve a skill name to its {@link SkillEntry}.
   * Returns `undefined` if the skill does not exist or its owning
   * extension is disabled.
   *
   * @param name - The skill name to look up
   * @returns The skill entry, or undefined if not found or disabled
   */
  resolveSkill(name: string): SkillEntry | undefined {
    const entry = this.skillMap.get(name);
    if (!entry || !this.isExtensionEnabled(entry.extensionName)) {
      return undefined;
    }

    return entry;
  }

  /**
   * Returns skill names whose owning extension is enabled.
   */
  getSkillNames(): string[] {
    return [...this.skillMap.entries()]
      .filter(([, entry]) => this.isExtensionEnabled(entry.extensionName))
      .map(([name]) => name);
  }

  /**
   * Returns the full skill map (read-only view).
   */
  getSkillMap(): ReadonlyMap<string, SkillEntry> {
    return this.skillMap;
  }

  /**
   * Scan all extension directories for co-located skills and populate
   * the skill map. Delegates to the shared loader in `src/skills/loader.ts`.
   */
  private async discoverSkills(): Promise<void> {
    this.skillMap.clear();

    const discovered = await discoverSkillsFn(this.extensionDirs);
    for (const [name, entry] of discovered) {
      this.skillMap.set(name, entry);
    }
  }

  /**
   * Load skill scripts for all discovered skills. Delegates to the
   * shared loader in `src/skills/loader.ts`.
   */
  private async loadSkillScripts(): Promise<void> {
    await loadSkillScriptsFn(this.skillMap, this.builtinExtensionsDir);
  }

  /**
   * Start watching the extensions directory for skill-related changes.
   * Debounces re-scans to avoid excessive I/O.
   */
  private startSkillWatcher(): void {
    const dirs = this.extensionDirs.filter((d): d is string => d != null);

    for (const dir of dirs) {
      try {
        const handle = fsWatch(dir, { recursive: true }, (_event, filename) => {
          if (!filename) return;
          // Only react to changes in skills/ subdirectories or SKILL.md files
          if (!filename.includes("skills/") && !filename.endsWith("SKILL.md")) return;

          if (this.skillWatcherTimer) clearTimeout(this.skillWatcherTimer);
          this.skillWatcherTimer = setTimeout(async () => {
            this.skillWatcherTimer = null;
            logger.info("Skill files changed - re-scanning...");
            await this.discoverSkills();
            await this.loadSkillScripts();
            this.onSkillMapChanged?.();
          }, 500);
        });
        handle.on("error", (err) => logger.error(`Skill watcher error for ${dir}:`, err));
        this.skillWatchers.push({ handle, dir });
      } catch (err) {
        logger.debug(`Could not start skill file watcher for ${dir}:`, err);
      }
    }

    logger.info(`Watching extension directories for skill changes: ${dirs.join(", ")}`);
  }

  /**
   * Discover skills and load their scripts without initializing extensions.
   * Called early in the boot sequence before the web server exists.
   */
  async discoverAndLoadSkills(): Promise<void> {
    await this.discoverSkills();
    await this.loadSkillScripts();
  }

  /**
   * Discover extension modules, resolve dependencies, and initialize
   * each extension in dependency order. Skills must already be discovered.
   *
   * @param deps - All runtime dependencies needed by extensions during initialization
   */
  async initializeAll(deps: RegistryInitDeps): Promise<void> {
    this.initDeps = deps;

    const discovered = await this.discoverExtensions();
    if (discovered.length === 0) {
      logger.info("No extensions discovered");
      this.startSkillWatcher();
      return;
    }

    // Resolve dependency order
    const { ordered, excluded, errors } = resolveDependencyOrder(discovered);
    for (const err of errors) {
      logger.error(err);
    }
    for (const ext of excluded) {
      logger.warn(`Extension "${ext.manifest.name}" excluded from loading`);
    }

    // Initialize in dependency order
    for (const ext of ordered) {
      const name = ext.manifest.name;

      // Skip extensions that failed dependency resolution
      if (this.skipExtensionNames.has(name)) {
        logger.warn(`Extension "${name}" skipped - external dependency resolution failed`);
        continue;
      }

      // Skip initialization for extensions disabled in the database (start as suspended)
      if (!ext.manifest.core && !this.isExtensionEnabled(name)) {
        this.loaded.push({
          name,
          extension: ext,
          modulePath: getDiscoveredModulePath(ext),
          tools: [],
          routes: [],
          queues: [],
          stepTypes: [],
          triggerTypes: [],
          connectionTypes: [],
          connectionUsageProviders: [],
          presentTypes: [],
          state: "suspended",
        });
        logger.debug(`Extension "${name}" is disabled - loaded as suspended`);
        continue;
      }

      await this.initializeExtension(ext, getDiscoveredModulePath(ext));
    }

    // Warn about cross-extension route collisions (do not reject)
    this.warnCrossExtensionRouteCollisions();

    logger.info(
      `Loaded ${this.loaded.length} extension(s): ${this.loaded
        .toSorted((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
        .map((l) => l.name)
        .join(", ")}`,
    );

    // Start watching for skill changes after everything is loaded
    this.startSkillWatcher();
  }

  /**
   * Scan the extensions directory (and any additional directories) for
   * subdirectories containing index.ts. Supports both top-level extensions
   * and extensions nested under core/.
   */
  private async discoverExtensions(): Promise<Extension[]> {
    return discoverExtensionsFn(this.extensionDirs);
  }

  /**
   * Validate that a module export satisfies the Extension interface.
   * Delegates to the standalone {@link validateExtensionFn} function.
   */
  validateExtension(ext: unknown, modulePath: string): ext is Extension {
    return validateExtensionFn(ext, modulePath);
  }

  /**
   * Log warnings for routes claimed by multiple extensions. Does not reject
   * any manifest - the first-loaded extension wins in the sidebar (sorted by order).
   */
  private warnCrossExtensionRouteCollisions(): void {
    const routeOwners = new Map<string, string[]>();

    for (const entry of this.loaded) {
      const ui = entry.extension.manifest.ui;
      if (!ui?.navigation) continue;
      for (const nav of ui.navigation) {
        const owners = routeOwners.get(nav.route);
        if (owners) {
          owners.push(entry.name);
        } else {
          routeOwners.set(nav.route, [entry.name]);
        }
      }
    }

    for (const [route, owners] of routeOwners) {
      if (owners.length > 1) {
        logger.warn(`Route "${route}" is declared by multiple extensions: ${owners.join(", ")}`);
      }
    }
  }

  /**
   * Initialize a single extension: create its context, call initialize(),
   * wire routes into Elysia, and track the loaded state.
   */
  private async initializeExtension(ext: Extension, modulePath?: string): Promise<void> {
    const name = ext.manifest.name;

    // Add to loaded list as suspended first, then activate
    const entry: LoadedEntry = {
      name,
      extension: ext,
      modulePath,
      tools: [],
      routes: [],
      queues: [],
      stepTypes: [],
      triggerTypes: [],
      connectionTypes: [],
      connectionUsageProviders: [],
      presentTypes: [],
      state: "suspended",
    };
    this.loaded.push(entry);

    try {
      await activateExtension(entry, this.getLifecycleState(), this.getActivationDeps());

      // Build a concise summary of what the extension registered
      const parts: string[] = [];
      if (entry.tools.length > 0) parts.push(`${entry.tools.length} tool(s)`);
      if (entry.routes.length > 0) parts.push(`${entry.routes.length} route(s)`);
      if (entry.queues.length > 0) parts.push(`${entry.queues.length} queue(s)`);
      const summary = parts.length > 0 ? ` (${parts.join(", ")})` : "";
      logger.info(`Initialized extension "${name}" v${ext.manifest.version}${summary}`);
    } catch (err) {
      logger.error(`Failed to initialize extension "${name}":`, err);
      // Entry remains in loaded list as suspended with error (set by activateExtension)
      if (!entry.error) {
        entry.error = err instanceof Error ? err.message : String(err);
      }
    }
  }

  /**
   * Aggregate tools from all loaded extensions.
   * Suspended extensions have empty tool arrays, so no filtering is needed.
   */
  getRegisteredTools(): AgentTool[] {
    return this.loaded.flatMap((l) => l.tools);
  }

  /**
   * Aggregate queues from all loaded extensions.
   *
   * @returns Flat array of all extension-registered queues
   */
  getRegisteredQueues(): ManagedQueuePort[] {
    return this.loaded.flatMap((l) => l.queues);
  }

  /**
   * Aggregate custom workflow step types from all active extensions.
   *
   * @returns Flat array of all registered step type entries
   */
  getRegisteredStepTypes(): RegisteredStepType[] {
    return this.loaded.filter((l) => l.state === "active").flatMap((l) => l.stepTypes);
  }

  /**
   * Aggregate workflow trigger types from all active extensions.
   *
   * @returns Flat array of all registered trigger type entries
   */
  getRegisteredTriggerTypes(): RegisteredTriggerType[] {
    return this.loaded.filter((l) => l.state === "active").flatMap((l) => l.triggerTypes);
  }

  /**
   * Returns all connection types registered by active extensions.
   *
   * @returns The registered connection types
   */
  getRegisteredConnectionTypes(): RegisteredConnectionType[] {
    return this.loaded.filter((l) => l.state === "active").flatMap((l) => l.connectionTypes);
  }

  /**
   * Returns the connection usage providers of active extensions.
   *
   * @returns One entry per provider, with the name of the extension that registered it
   */
  getConnectionUsageProviders(): { extensionName: string; provider: ConnectionUsageProvider }[] {
    return this.loaded
      .filter((l) => l.state === "active")
      .flatMap((l) => l.connectionUsageProviders.map((provider) => ({ extensionName: l.name, provider })));
  }

  /**
   * Return read-only serialized metadata for every custom workflow step type
   * registered by active extensions.
   *
   * This is the in-process counterpart to the `ui.stepTypes` data exposed over
   * HTTP by {@link getLoadedExtensionInfo}; both share {@link serializeStepTypes},
   * so the shapes cannot drift. Callers receive plain JSON-Schema/metadata
   * objects (config + output schemas as JSON Schema), never the live handler,
   * so the result is safe to hand to extensions without leaking `execute` or
   * allowing mutation of registry internals.
   *
   * Note: this covers the step types registered through the step-type
   * registry: the extension types, plus the built-in `emit`, whose executor
   * the workflows core extension registers. The other built-in types
   * (`BUILTIN_STEP_TYPES` in `shared/workflows.ts`) are executed by the
   * engine and are not included here.
   *
   * @returns Serialized {@link StepTypeInfo} for all registered step types
   */
  listStepTypes(): StepTypeInfo[] {
    return serializeStepTypes(this.getRegisteredStepTypes());
  }

  /**
   * Replace the runtime warnings of a loaded extension (backs
   * `ctx.status.setWarnings()`). Broadcasts `extension_schemas_changed` when
   * the warnings actually changed, so connected clients refetch the list.
   *
   * @param name - The extension manifest name
   * @param warnings - The normalized warning messages (empty clears them)
   */
  private setExtensionWarnings(name: string, warnings: string[]): void {
    const entry = this.loaded.find((l) => l.name === name);
    if (!entry) return;
    const previous = entry.warnings ?? [];
    if (previous.length === warnings.length && previous.every((w, i) => w === warnings[i])) return;
    entry.warnings = warnings;
    this.initDeps?.broadcastFn({ type: "extension_schemas_changed", name });
  }

  /**
   * Check whether an extension is enabled by querying the
   * `extension_settings` table. Extensions with no row are
   * treated as disabled. Core extensions (manifest.core === true)
   * are always enabled regardless of database state.
   *
   * @param name - The extension manifest name
   * @returns `true` if the extension is core or its settings row enables it; `false` without a row
   */
  private isExtensionEnabled(name: string): boolean {
    // Core extensions cannot be disabled
    const loaded = this.loaded.find((l) => l.name === name);
    if (loaded?.extension.manifest.core) return true;

    const db = getDb();
    const row = db
      .select({ enabled: schema.extensionSettings.enabled })
      .from(schema.extensionSettings)
      .where(eq(schema.extensionSettings.name, name))
      .get();
    return row ? row.enabled : false;
  }

  /**
   * Return metadata for all loaded extensions, merged with their
   * enabled/disabled state from the database.
   *
   * @returns Array of {@link ExtensionInfo} objects
   */
  getLoadedExtensionInfo(): ExtensionInfo[] {
    const builtinNames = this.getBuiltinExtensionNames();
    return this.loaded.map((l) => {
      let skillCount = 0;
      for (const entry of this.skillMap.values()) {
        if (entry.extensionName === l.name) skillCount++;
      }
      return {
        name: l.name,
        version: l.extension.manifest.version,
        description: l.extension.manifest.description ?? "",
        enabled: this.isExtensionEnabled(l.name),
        source: l.extension.manifest.core
          ? ("core" as const)
          : builtinNames.has(l.name)
            ? ("builtin" as const)
            : ("external" as const),
        core: l.extension.manifest.core ?? false,
        deprecated: l.extension.manifest.deprecated?.trim() || null,
        toolCount: l.tools.length,
        routeCount: l.routes.length,
        queueCount: l.queues.length,
        skillCount,
        settingsSchema: l.extension.manifest.settingsSchema ?? null,
        secretsSchema: l.extension.manifest.secretsSchema ?? null,
        error: l.error ?? null,
        warnings: l.warnings ?? [],
        ui: (() => {
          const manifestUi = l.extension.manifest.ui ?? null;
          const registeredStepTypes = serializeStepTypes(l.stepTypes);
          const registeredTriggerTypes = serializeTriggerTypes(l.triggerTypes);
          if (!manifestUi && registeredStepTypes.length === 0 && registeredTriggerTypes.length === 0) return null;
          // Before the first build (suspended extensions) pages are listed without modules.
          const pages = l.uiPages ?? manifestUi?.pages?.map((p) => ({ id: p.id, title: p.title }));
          // Card renderers are listed only while active: their types exist only then.
          const presenters = l.state === "active" ? l.uiPresenters : undefined;
          return {
            navigation: manifestUi?.navigation ?? [],
            ...(pages && pages.length > 0 ? { pages } : {}),
            ...(presenters && presenters.length > 0 ? { presenters } : {}),
            stepTypes: registeredStepTypes.length > 0 ? registeredStepTypes : undefined,
            triggerTypes: registeredTriggerTypes.length > 0 ? registeredTriggerTypes : undefined,
          };
        })(),
      };
    });
  }

  /**
   * Dynamically load and initialize a single extension at runtime (post-boot).
   * Imports the module with cache-busting, validates, checks dependencies,
   * initializes, wires routes, discovers skills, and broadcasts a lifecycle event.
   *
   * @param modulePath - Absolute path to the extension's index.ts
   * @returns `true` on success, `false` on failure
   */
  async loadOne(modulePath: string): Promise<boolean> {
    if (!this.initDeps) {
      logger.error("Cannot loadOne before initializeAll has been called");
      return false;
    }

    // Resolve external dependencies before importing (tsconfig + npm packages)
    const extensionDir = modulePath.replace(/\/index\.ts$/, "");
    const fail = (reason: string): false => {
      this.loadFailures.set(resolve(extensionDir), { reason, at: Date.now() });
      return false;
    };
    const externalDir = this.extensionDirs[1];
    if (externalDir && extensionDir.startsWith(externalDir)) {
      const resolver = new ExternalDependencyResolver({ coreProjectDir: PROJECT_DIR });
      const result = await resolver.resolveOne(extensionDir);
      if (result.depsInstalled === false) {
        logger.error(`External dependency resolution failed for "${result.name}": ${result.error ?? "unknown error"}`);
        return fail(`Dependency resolution failed: ${result.error ?? "unknown error"}`);
      }
    }

    // The cache-busting query below only renews index.ts itself; its own imports
    // (sibling modules, package.json, node_modules) stay cached by path. Drop
    // them so a reload or update picks up every changed file. Under
    // `bun --watch`/`--hot` this has no effect (Bun keeps its own module
    // registry there); a restart is needed in that mode.
    purgeModuleCache(extensionDir);

    // Import with cache-busting to bypass Bun's module cache (the counter keeps
    // two loads within the same millisecond from sharing a cache entry)
    const cacheBustedPath = `${modulePath}?v=${Date.now()}-${++this.importCounter}`;
    let ext: Extension | null = null;

    try {
      const mod = await import(cacheBustedPath);
      const candidate = mod.default ?? mod;

      if (!this.validateExtension(candidate, modulePath)) {
        return fail("Invalid extension module (see server log)");
      }

      ext = candidate;
    } catch (err) {
      logger.error(`Failed to import extension module at ${modulePath}:`, err);
      return fail(`Import failed: ${(err as Error).message ?? err}`);
    }

    const name = ext.manifest.name;

    // Check for duplicate name
    if (this.loaded.some((l) => l.name === name)) {
      logger.error(`Cannot load extension "${name}": already loaded`);
      return fail(`An extension named "${name}" is already loaded`);
    }

    // Check dependencies against currently loaded extensions
    const deps = ext.manifest.dependencies ?? [];
    const loadedNames = new Set(this.loaded.map((l) => l.name));
    const missingDeps = deps.filter((dep) => !loadedNames.has(dep));
    if (missingDeps.length > 0) {
      logger.error(`Cannot load extension "${name}": missing dependencies: ${missingDeps.join(", ")}`);
      return fail(`Missing dependencies: ${missingDeps.join(", ")}`);
    }

    // Add to loaded list as suspended, then activate unless the operator disabled
    // it: a reload, hub update or rollback must not restart a disabled extension,
    // and a new one waits to be enabled, as at boot.
    this.loaded.push({
      name,
      extension: ext,
      modulePath,
      tools: [],
      routes: [],
      queues: [],
      stepTypes: [],
      triggerTypes: [],
      connectionTypes: [],
      connectionUsageProviders: [],
      presentTypes: [],
      state: "suspended",
    });

    try {
      if (this.isExtensionEnabled(name)) {
        await this.activate(name);
      } else {
        logger.debug(`Extension "${name}" is disabled - loaded as suspended`);
      }
    } catch (err) {
      logger.error(`Failed to activate extension "${name}":`, err);
      // Remove the entry from the loaded list so it doesn't block future load attempts.
      // The entry was added as suspended with empty registrations, so no cleanup is needed
      // beyond what activate()'s own catch already handled (stepTypeNameSet, toolNameSet, etc.).
      const failIdx = this.loaded.findIndex((l) => l.name === name);
      if (failIdx !== -1) {
        this.loaded.splice(failIdx, 1);
      }
      return fail(`Activation failed: ${(err as Error).message ?? err}`);
    }
    this.loadFailures.delete(resolve(extensionDir));

    // Discover skills for this extension
    const extDir = modulePath.replace(/\/index\.ts$/, "");
    const skillsFound = await this.discoverSkillsForExtension(name, extDir);
    if (skillsFound) {
      this.onSkillMapChanged?.();
    }

    // Broadcast "loaded" lifecycle event (distinct from "activated" which activate() already sent)
    this.initDeps.broadcastFn({
      type: "extension_lifecycle",
      action: "loaded",
      name,
      version: ext.manifest.version,
    });

    logger.info(`Hot-loaded extension "${name}" v${ext.manifest.version}`);
    return true;
  }

  /**
   * Deactivate a loaded extension: calls shutdown(), tears down all registrations
   * (tools, routes, queues, events), and transitions the extension to suspended state.
   * The extension remains in the loaded list for re-activation later.
   *
   * No-op if the extension is already suspended.
   *
   * @param name - The extension manifest name to deactivate
   * @throws If no extension with the given name is loaded
   */
  async deactivate(name: string): Promise<void> {
    const entry = this.loaded.find((l) => l.name === name);
    if (!entry) {
      throw new Error(`Cannot deactivate extension "${name}": not found in loaded list`);
    }

    await deactivateExtension(entry, this.getLifecycleState(), this.initDeps?.broadcastFn);
  }

  /**
   * Activate a suspended extension: creates a fresh ExtensionContext, calls
   * initialize(), wires registrations, and transitions to active state.
   *
   * No-op if the extension is already active.
   *
   * @param name - The extension manifest name to activate
   * @throws If no extension with the given name is loaded, or if initialize() fails
   */
  async activate(name: string): Promise<void> {
    const entry = this.loaded.find((l) => l.name === name);
    if (!entry) {
      throw new Error(`Cannot activate extension "${name}": not found in loaded list`);
    }

    if (!this.initDeps) {
      throw new Error(`Cannot activate extension "${name}": registry not initialized`);
    }

    await activateExtension(entry, this.getLifecycleState(), this.getActivationDeps());
  }

  /**
   * Unload a single extension at runtime: deactivates it, removes it from
   * the loaded list, cleans up skills, and broadcasts a lifecycle event.
   *
   * @param name - The extension manifest name to unload
   * @returns `true` on success, `false` if extension not found
   */
  async unloadOne(name: string): Promise<boolean> {
    const idx = this.loaded.findIndex((l) => l.name === name);
    if (idx === -1) {
      logger.warn(`Cannot unload extension "${name}": not found in loaded list`);
      return false;
    }

    const entry = this.loaded[idx]!;
    const version = entry.extension.manifest.version;

    // Deactivate (shutdown + cleanup) -- no-op if already suspended
    await this.deactivate(name);

    // Remove from loaded list and drop its compiled UI bundles
    this.loaded.splice(idx, 1);
    if (entry.extension.manifest.ui?.pages?.length || entry.extension.manifest.ui?.presenters?.length) {
      await removeExtensionUi(name).catch((err) => logger.warn(`Failed to remove UI bundles of "${name}":`, err));
    }

    // Remove skills owned by this extension
    let skillsRemoved = false;
    for (const [skillName, skillEntry] of this.skillMap) {
      if (skillEntry.extensionName === name) {
        this.skillMap.delete(skillName);
        skillsRemoved = true;
      }
    }
    if (skillsRemoved) {
      this.onSkillMapChanged?.();
    }

    // Broadcast lifecycle event
    if (this.initDeps) {
      this.initDeps.broadcastFn({
        type: "extension_lifecycle",
        action: "unloaded",
        name,
        version,
      });
    }

    logger.info(`Unloaded extension "${name}" v${version}`);
    return true;
  }

  /**
   * Discover skills for a single extension directory and merge into the skill map.
   *
   * @param extensionName - The extension name that owns these skills
   * @param extDir - Absolute path to the extension directory
   * @returns `true` if any skills were discovered
   */
  private async discoverSkillsForExtension(extensionName: string, extDir: string): Promise<boolean> {
    return discoverExtensionSkills(extensionName, extDir, this.skillMap);
  }

  /**
   * Shutdown all extensions in reverse initialization order.
   * Catches and logs errors per extension so one failure doesn't block others.
   */
  async shutdownAll(): Promise<void> {
    // Stop all skill watchers
    for (const w of this.skillWatchers) {
      try {
        w.handle.close();
      } catch {
        /* ignore */
      }
    }
    this.skillWatchers = [];
    if (this.skillWatcherTimer) {
      clearTimeout(this.skillWatcherTimer);
      this.skillWatcherTimer = null;
    }

    // Reverse init order
    const reversed = [...this.loaded].reverse();
    const state = this.getLifecycleState();

    for (const entry of reversed) {
      try {
        await entry.extension.shutdown();
        logger.debug(`Shut down extension "${entry.name}"`);
      } catch (err) {
        logger.error(`Error shutting down extension "${entry.name}":`, err);
      }

      await cleanupRegistrations(entry, state);
    }

    this.loaded = [];
    logger.info("All extensions shut down");

    // Close the shared FlowProducer
    await this.flowProducer.close();
  }

  // ---------------------------------------------------------------------------
  // Private helpers for lifecycle delegation
  // ---------------------------------------------------------------------------

  /** Returns the subset of registry state needed by lifecycle operations. */
  private getLifecycleState(): LifecycleState {
    return {
      toolNameSet: this.toolNameSet,
      routeKeySet: this.routeKeySet,
      stepTypeNameSet: this.stepTypeNameSet,
      triggerTypeNameSet: this.triggerTypeNameSet,
      connectionTypeNameSet: this.connectionTypeNameSet,
      routeRegistry: this.initDeps?.routeRegistry,
      eventBus: this.eventBus,
    };
  }

  /** Builds the activation dependencies for the lifecycle module. */
  private getActivationDeps(): ActivationDeps {
    const deps = this.initDeps!;
    return {
      buildContextDeps: (extensionName: string, ext: Extension): ExtensionContextDeps => ({
        extensionName,
        workDir: this.workDir,
        dataDir: this.dataDir,
        extensionsDir: this.builtinExtensionsDir,
        toolNameSet: this.toolNameSet,
        routeKeySet: this.routeKeySet,
        stepTypeNameSet: this.stepTypeNameSet,
        triggerTypeNameSet: this.triggerTypeNameSet,
        connectionTypeNameSet: this.connectionTypeNameSet,
        eventBus: this.eventBus,
        broadcastFn: deps.broadcastFn,
        flowProducer: this.flowProducer,
        resolveSkillFn: (n) => this.resolveSkill(n),
        database: deps.database,
        getCoreQueueFn: this.getCoreQueueFn,
        getExtensionQueuesFn: () => this.getRegisteredQueues(),
        runAgentFn: deps.runAgentFn,
        sessionStore: deps.sessionStore,
        isExtensionEnabledFn: (n) => this.isExtensionEnabled(n),
        secretVault: deps.secretVault,
        variableStore: deps.variableStore,
        connectionService: deps.connectionService,
        hitlService: deps.hitlService,
        taskNotifier: deps.taskNotifier,
        portalApi: deps.portalApi,
        externalExtensionsApi: this.externalExtensionsApi,
        identityApi: deps.userStore
          ? createIdentityApi(deps.userStore, { extensionName, log: (message) => logger.info(message) })
          : undefined,
        routeRegistry: deps.routeRegistry,
        rescanSkillsFn: () => this.discoverAndLoadSkills(),
        getSkillNamesFn: () => this.getSkillNames(),
        getStepHandlerFn: (type) => this.getRegisteredStepTypes().find((st) => st.type === type)?.handler,
        listStepTypesFn: () => this.listStepTypes(),
        getTriggerTypeFn: (type) => this.getRegisteredTriggerTypes().find((tt) => tt.type === type)?.definition,
        listTriggerTypesFn: () => serializeTriggerTypes(this.getRegisteredTriggerTypes()),
        setWarningsFn: (n, warnings) => this.setExtensionWarnings(n, warnings),
        settingsSchema: ext.manifest.settingsSchema as Record<string, unknown> | undefined,
      }),
      broadcastFn: deps.broadcastFn,
      onQueueCreated: deps.onQueueCreated,
      buildUiFn: (entry) => this.buildUi(entry),
      loadLocalesFn: (entry) => this.loadLocales(entry),
    };
  }

  /**
   * Compiles an extension's declared UI pages and card renderers. Never
   * throws: build failures are logged and reported on the returned items.
   *
   * @param entry - The loaded extension entry
   * @returns Compiled page and card descriptors (each undefined when none is declared)
   */
  private async buildUi(entry: LoadedEntry): Promise<BuiltExtensionUi> {
    const declaredPages = entry.extension.manifest.ui?.pages ?? [];
    const declaredPresenters = entry.extension.manifest.ui?.presenters ?? [];
    if (declaredPages.length === 0 && declaredPresenters.length === 0) return {};
    const nonEmpty = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);
    if (!entry.modulePath) {
      logger.warn(`Extension "${entry.name}" declares UI pages but its directory is unknown - skipping UI build`);
      const error = "Extension directory unknown";
      return {
        pages: nonEmpty(declaredPages.map((p) => ({ id: p.id, title: p.title, error }))),
        presenters: nonEmpty(declaredPresenters.map((p) => ({ type: `${entry.name}:${p.type}`, error }))),
      };
    }
    const result = await buildExtensionUi({
      name: entry.name,
      dir: dirname(entry.modulePath),
      pages: declaredPages,
      presenters: declaredPresenters,
    });
    const failed = [...result.pages, ...result.presenters].filter((p) => p.error);
    if (failed.length > 0) {
      logger.error(`UI build failed for extension "${entry.name}":\n${failed[0]?.error}`);
    } else if (!result.cached) {
      logger.info(
        `Built UI for extension "${entry.name}" (${result.pages.length} page(s), ${result.presenters.length} card(s))`,
      );
    }
    return { pages: nonEmpty(result.pages), presenters: nonEmpty(result.presenters) };
  }

  /**
   * Loads an extension's translation catalogs. Never throws.
   *
   * @param entry - The loaded extension entry
   * @returns The catalogs keyed by locale (empty when the extension has none or its directory is unknown)
   */
  private async loadLocales(entry: LoadedEntry): Promise<ExtensionLocales> {
    if (!entry.modulePath) return {};
    return loadExtensionLocales(entry.name, dirname(entry.modulePath));
  }

  /**
   * Reloads an extension's translation catalogs (e.g. after its `locales/`
   * files changed) and broadcasts a `locales_updated` lifecycle event so
   * clients refetch them.
   *
   * @param name - Extension name
   * @returns `true` when the catalogs were reloaded, `false` if the extension is unknown or suspended
   */
  async reloadLocales(name: string): Promise<boolean> {
    const entry = this.loaded.find((l) => l.name === name);
    if (entry?.state !== "active") return false;
    entry.locales = await this.loadLocales(entry);
    this.initDeps?.broadcastFn({
      type: "extension_lifecycle",
      action: "locales_updated",
      name,
      version: entry.extension.manifest.version,
    });
    return true;
  }

  /**
   * Returns the translation catalogs of all loaded extensions for a locale,
   * together with their English fallback catalogs.
   *
   * @param locale - Requested locale
   * @returns Catalogs per extension name, keyed by locale (only locales the extension ships)
   */
  getLocaleCatalogs(locale: Locale): Record<string, ExtensionLocales> {
    const result: Record<string, ExtensionLocales> = {};
    for (const l of this.loaded) {
      if (!l.locales) continue;
      const catalogs: ExtensionLocales = {};
      for (const loc of new Set<Locale>([locale, FALLBACK_LOCALE])) {
        const messages = l.locales[loc];
        if (messages) catalogs[loc] = messages;
      }
      if (Object.keys(catalogs).length > 0) result[l.name] = catalogs;
    }
    return result;
  }

  /**
   * Rebuilds an active extension's UI pages (e.g. after its `ui/` sources
   * changed) and broadcasts a `ui_updated` lifecycle event so open pages remount.
   *
   * @param name - Extension name
   * @returns `true` when the extension was rebuilt, `false` if it is unknown or suspended
   */
  async rebuildUi(name: string): Promise<boolean> {
    const entry = this.loaded.find((l) => l.name === name);
    if (entry?.state !== "active") return false;
    const ui = await this.buildUi(entry);
    entry.uiPages = ui.pages;
    entry.uiPresenters = ui.presenters;
    this.initDeps?.broadcastFn({
      type: "extension_lifecycle",
      action: "ui_updated",
      name,
      version: entry.extension.manifest.version,
    });
    return true;
  }
}

/**
 * Removes every cached module below a directory from Bun's module registry
 * (`require.cache` covers ES modules too), so the next import reads them again.
 *
 * @param dir - Extension directory
 */
function purgeModuleCache(dir: string): void {
  const prefix = `${resolve(dir)}/`;
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(prefix)) delete require.cache[key];
  }
}
