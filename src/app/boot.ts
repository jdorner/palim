/**
 * AppBootstrap - Orchestrates the full application startup sequence.
 *
 * Separates *construction* (what to create) from *lifecycle* (when to start).
 * This eliminates the god-object pattern in main.ts and makes startup
 * explicit, testable, and self-documenting.
 */

import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { OAUTH_CALLBACK_PATH } from "@shared/connections";
import { isCancelReason } from "@shared/jobs";
import type { WebSocketMessage } from "@shared/websocket";
import { AuthService, seedAuth, setIdentityMinter, setWorkflowsAccount, UserStore } from "@src/auth";
import {
  AUTH_ADMIN_PASSWORD,
  AUTH_ADMIN_USER,
  AUTH_SESSION_TTL_MS,
  BUILTIN_EXTENSIONS_DIR,
  configuredPublicUrl,
  DATA_DIR,
  EXTERNAL_EXTENSIONS_DIR,
  HITL_ENABLED,
  PORTAL_PUBLIC_URL,
  PORTAL_UPLOADS_DIR,
  PROJECT_DIR,
  publicBaseUrl,
  WEB_HOST,
  WEB_PORT,
  WORK_DIR,
  WORKFLOW_TIMEZONE,
} from "@src/config";
import { oauthClientMetadataUrl } from "@src/connections/oauth/clientMetadata";
import { defaultOAuthHttp } from "@src/connections/oauth/protocol";
import { OAuthSignIn } from "@src/connections/oauth/signIn";
import { ConnectionService } from "@src/connections/service";
import { ConnectionTypeRegistry, serializeConnectionType } from "@src/connections/typeRegistry";
import { closeDb, getDb } from "@src/db";
import type {
  CoreQueueName,
  HttpMethod,
  RegistryInitDeps,
  RouteHandler,
  RouteOptions,
  RouteRegistry,
  RunAgentOptions,
} from "@src/extensions";
import { ExtensionRegistry } from "@src/extensions";
import type { EventBus } from "@src/extensions/engine/eventBus";
import { ExtensionWatcher } from "@src/extensions/engine/extensionWatcher";
import { ExternalDependencyResolver } from "@src/extensions/engine/externalDependencyResolver";
import {
  createHitlService,
  createRecipientDirectory,
  createTaskNotifier,
  createUserDirectory,
  TaskStore,
  workDirTaskFiles,
} from "@src/hitl";
import type { AgentJob, AgentProcessorConfig, AgentProcessorResult, ChatJob } from "@src/jobs";
import { runAgent as coreRunAgent } from "@src/jobs";
import { detectAndSetProvider, fetchAvailableModels, getModelForIntent, type ResolvedModel } from "@src/models";
import {
  createPortalApi,
  createPortalLauncherRegistry,
  createSubmissionViews,
  PortalSubmissions,
  PortalUploads,
} from "@src/portal";
import { registerFilePresentType, registerSetupPresentTypes } from "@src/present";
import type { ManagedQueuePort, QueueJob } from "@src/queue";
import { closeLogStore, startLogPurgeTimer } from "@src/queue";
import { SecretVault, VaultKeyMismatchError } from "@src/secrets/vault";
import { deleteNonChatSessions, getSessionStore, startSessionPurgeTimer, stopSessionPurgeTimer } from "@src/session";
import { createSessionChangeNotifier } from "@src/session/sessionEvents";
import { SANDBOX_TOOL_NAMES } from "@src/tools/file";
import type { SkillEntry } from "@src/tools/sandbox";
import { createShell } from "@src/tools/sandbox";
import { isLLMConnectionError } from "@src/utils/error";
import { setSystemToken } from "@src/utils/fetch";
import { mainLogger as log } from "@src/utils/logger";
import { VariableStore } from "@src/variables/store";
import { mapAgentEventToChatEvent } from "@src/web/chatEvents";
import { setConnectionLister } from "@src/web/dynamicProviders";
import type { QueueMonitor } from "@src/web/monitor";
import { createWebServer, startWebServer } from "@src/web/server";
import { registerSessionChat, unregisterSessionChat } from "@src/web/sessionChatMap";
import { cleanWorkflowRunsWithoutJobs, forgetWorkflowRuns, workflowRunCleanDecision } from "@src/web/workflowRunHooks";
import { shutdownManager } from "bunqueue/client";
import type { AnyElysia } from "elysia";
import { createCoreQueues } from "./queueFactory";
import { deriveMasterKey } from "./secretFactory";

/** Resolves the currently selected (chat) model and its thinking level. */
function getSelectedModel(): Promise<ResolvedModel> {
  return getModelForIntent("chat");
}

// ---------------------------------------------------------------------------
// Skill resolver helper
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Tool resolver for extension tools
// ---------------------------------------------------------------------------

/** Resolves a non-sandbox tool name to its {@link AgentTool} instance. */
function createToolResolver(extensionTools: () => AgentTool[]) {
  return (name: string): AgentTool | undefined => {
    // Extension-registered tools take priority (most recently loaded)
    for (const t of extensionTools()) {
      if (t.name === name) return t;
    }
    return undefined;
  };
}

// ---------------------------------------------------------------------------
// Core job runner wrappers for extensions
// ---------------------------------------------------------------------------

function createExtensionRunAgent(
  resolveSkill: (name: string) => SkillEntry | undefined,
  getExtensionTools: () => AgentTool[],
  getApiKey: () => string,
  getEventBus: () => EventBus,
): (job: QueueJob<unknown>, opts: RunAgentOptions) => Promise<AgentProcessorResult> {
  return async (job, opts) => {
    const toolNames = opts.tools ?? [];
    if (opts.skills && !toolNames.includes("exec")) {
      toolNames.unshift("exec");
    }

    // Create a shell whenever any sandbox tool is requested, not only when skills are present.
    // Without this, tools like "exec" would be silently dropped from the LLM call.
    const needsShell = toolNames.some((name) => SANDBOX_TOOL_NAMES.has(name));

    const resolved = await getModelForIntent(opts.intent ?? "chat");
    const config: AgentProcessorConfig = {
      model: resolved.model,
      tools: toolNames,
      toolResolver: createToolResolver(getExtensionTools),
      apiKey: getApiKey(),
      systemPrompt: opts.systemPrompt,
      thinkingLevel: opts.thinkingLevel ?? resolved.thinkingLevel,
      sessionId: opts.sessionId,
      shellFactory: needsShell ? (skills) => createShell({ skills, resolveSkill }) : undefined,
      skills: opts.skills,
      eventBus: getEventBus(),
    };

    return coreRunAgent(job, config, opts.onAgentEvent);
  };
}

// ---------------------------------------------------------------------------
// AppBootstrap class
// ---------------------------------------------------------------------------

/**
 * Orchestrates the full application startup sequence.
 *
 * Construction phase (`create()`): Builds all subsystems in dependency order.
 * Startup phase (`start()`): Wires runtime dependencies, starts extensions, listens.
 */
export class AppBootstrap {
  /** Guards against duplicate shutdown invocations and suppresses stale I/O errors during teardown. */
  private isShuttingDown = false;

  /** Watches EXTERNAL_EXTENSIONS_DIR for hot-load/unload of extension directories. */
  private extensionWatcher: ExtensionWatcher | null = null;

  private constructor(
    private registry: ExtensionRegistry,
    private agentQueue: ManagedQueuePort<AgentJob>,
    private chatQueue: ManagedQueuePort<ChatJob>,
    private monitor: QueueMonitor,
    private app: AnyElysia,
    private registryInitDeps: RegistryInitDeps,
    private authService: AuthService,
    private portalUploads?: PortalUploads,
  ) {}

  /**
   * Constructs all application subsystems in dependency order:
   * 1. Model discovery (async, best-effort)
   * 2. Session store & DB initialization
   * 3. Extension registry + skill discovery
   * 4. Core queues (agents, chat, skill request)
   * 5. Web server
   */
  static async create(): Promise<AppBootstrap> {
    // ---------------------------------------------------------------------------
    // Model discovery - detect provider topology and fetch available models
    // ---------------------------------------------------------------------------
    try {
      await detectAndSetProvider();
      await fetchAvailableModels();
    } catch (err) {
      log.error("LLM endpoint unreachable - cannot detect model provider:", (err as Error).message);
      process.exit(1);
    }

    // Ensure the data directory exists and set DATA_PATH for bunqueue (it reads this env var internally)
    mkdirSync(DATA_DIR, { recursive: true });
    process.env.DATA_PATH = join(DATA_DIR, "bunqueue.db");

    // Initialize session store (opens DB, runs migrations)
    getSessionStore(getDb());

    // ---------------------------------------------------------------------------
    // Read boot-time secrets from process.env (loaded by dotenvx.config() in main.ts)
    // ---------------------------------------------------------------------------
    const openaiApiKey = process.env.OPENAI_API_KEY ?? "";
    if (!openaiApiKey) {
      log.warn("Missing OPENAI_API_KEY!");
    }

    // ---------------------------------------------------------------------------
    // Initialize secret vault
    // ---------------------------------------------------------------------------
    let secretVault: SecretVault | undefined;

    try {
      const masterKey = await deriveMasterKey();
      if (masterKey) {
        secretVault = await SecretVault.create({
          database: getDb() as any,
          masterKey: masterKey.key,
          legacyKeys: masterKey.legacyKeys,
        });
        log.info("SecretVault initialized (extension secrets available via web UI)");
      } else {
        log.warn("SecretVault disabled: no SECRETS_MASTER_KEY or .env.keys available");
      }
    } catch (err) {
      // A wrong master key must stop the boot: running on would hide that every
      // stored secret is unreadable.
      if (err instanceof VaultKeyMismatchError) throw err;
      log.error("SecretVault initialization failed:", (err as Error).message);
      log.warn("Extension web secret storage will be unavailable");
    }

    // ---------------------------------------------------------------------------
    // Initialize variable store (plaintext, always available - no master key)
    // ---------------------------------------------------------------------------
    const variableStore = new VariableStore(getDb());

    // ---------------------------------------------------------------------------
    // Initialize connections (core types now; extension types once the registry exists)
    // ---------------------------------------------------------------------------
    const connectionTypes = new ConnectionTypeRegistry();
    const connectionService = new ConnectionService(getDb(), () => secretVault, connectionTypes);
    const connectionSignIn = new OAuthSignIn({
      service: connectionService,
      http: defaultOAuthHttp,
      redirectUri: () => `${publicBaseUrl()}${OAUTH_CALLBACK_PATH}`,
      clientMetadataUrl: () => oauthClientMetadataUrl(configuredPublicUrl()),
    });
    setConnectionLister(() => connectionService.list());

    // Chat cards for setting up connections, secrets and variables (the sandbox program `present`).
    registerSetupPresentTypes({
      getConnection: (name) => connectionService.get(name),
      connectionTypes: () => connectionTypes.list().map(serializeConnectionType),
      globalSecrets: () => secretVault?.listGlobal(),
      hasVariable: (key) => variableStore.has(key),
    });
    // Chat cards for files of the work directory.
    registerFilePresentType(WORK_DIR);

    // ---------------------------------------------------------------------------
    // Initialize user management (users, roles, RBAC) and seed the admin.
    // ---------------------------------------------------------------------------
    const userStore = new UserStore(getDb());
    const authService = new AuthService(userStore, { sessionTtlMs: AUTH_SESSION_TTL_MS });

    // ---------------------------------------------------------------------------
    // Initialize human tasks (HITL), answered by users in the portal.
    // Experimental: only when HITL_ENABLED is set.
    // ---------------------------------------------------------------------------
    const portalUploads = HITL_ENABLED
      ? new PortalUploads({ db: getDb(), dir: PORTAL_UPLOADS_DIR, workDir: WORK_DIR })
      : undefined;
    const taskFiles = workDirTaskFiles(WORK_DIR);
    const taskStore = new TaskStore(getDb());
    const hitlService = HITL_ENABLED
      ? createHitlService({
          store: taskStore,
          uploads: portalUploads,
          files: taskFiles,
          directory: createUserDirectory(userStore),
        })
      : undefined;
    const taskNotifier = hitlService
      ? createTaskNotifier({
          db: getDb(),
          store: taskStore,
          hitl: hitlService,
          directory: createRecipientDirectory(userStore),
          portalUrl: PORTAL_PUBLIC_URL,
          timeZone: WORKFLOW_TIMEZONE,
        })
      : undefined;
    if (!HITL_ENABLED) log.info("Human tasks (HITL) are disabled (set HITL_ENABLED=true to enable)");
    // Portal workflow launchers live in the portal, which only exists with HITL.
    const portalLaunchers = HITL_ENABLED ? createPortalLauncherRegistry() : undefined;
    const portalSubmissions = HITL_ENABLED ? new PortalSubmissions(getDb()) : undefined;
    try {
      const seed = await seedAuth({
        userStore,
        authService,
        db: getDb(),
        adminUsername: AUTH_ADMIN_USER,
        adminPassword: AUTH_ADMIN_PASSWORD,
      });
      if (seed.createdAdmin) {
        log.info(
          `Seeded admin user "${AUTH_ADMIN_USER}" (claimed ${seed.claimedSessions} session(s), ${seed.claimedTriggers} trigger(s))`,
        );
        if (seed.generatedPassword) {
          log.warn(
            `Generated one-time admin password for "${AUTH_ADMIN_USER}": ${seed.generatedPassword} - log in and change it now (set AUTH_ADMIN_PASSWORD to avoid this).`,
          );
        }
      }
      // Wire the narrow system-principal token for genuine background/boot
      // internal calls (no originating user) into the fetch layer. The provider
      // mints short-lived tokens on demand; mintInternalToken caches and renews
      // them, so the system token never goes stale on a long-running process.
      const systemUserId = seed.systemUserId;
      if (!authService.mintInternalToken(systemUserId, 60 * 60 * 1000)) {
        log.warn("Failed to mint system internal token - background internal calls will be unauthenticated");
      }
      setSystemToken(() => authService.mintInternalToken(systemUserId, 60 * 60 * 1000)?.token ?? "");
      // Install the process-wide identity minter so job producers deep in
      // extension code (e.g. the workflows DAG step worker) can bind per-job
      // identity without threading the auth service through every layer.
      setIdentityMinter(
        (userId, ttlMs) => authService.mintInternalToken(userId, ttlMs ?? 60 * 60 * 1000)?.token ?? null,
      );
      setWorkflowsAccount(seed.workflowsUserId);
    } catch (err) {
      log.error("Auth seeding failed:", (err as Error).message);
      throw err;
    }

    // Core queue lookup for extensions
    const coreQueues = new Map<CoreQueueName, ManagedQueuePort>();

    // ---------------------------------------------------------------------------
    // Create extension registry
    // ---------------------------------------------------------------------------
    const registry = new ExtensionRegistry({
      extensionDirs: [BUILTIN_EXTENSIONS_DIR, EXTERNAL_EXTENSIONS_DIR],
      workDir: WORK_DIR,
      dataDir: DATA_DIR,
      getCoreQueueFn: (name: CoreQueueName) => coreQueues.get(name),
      onSkillMapChanged: () => {
        log.info("Skill map changed - system prompts will update on next job");
      },
    });
    connectionTypes.setExtensionTypes(() => registry.getRegisteredConnectionTypes());

    registry.registerCoreTools(
      [...SANDBOX_TOOL_NAMES].map(
        (name) =>
          ({
            name,
            label: name,
            description: "",
            parameters: {},
            execute: async () => ({ content: [], details: {} }),
          }) as AgentTool,
      ),
    );

    await registry.discoverAndLoadSkills();

    // ---------------------------------------------------------------------------
    // Resolve external extension dependencies (tsconfig + npm install)
    // ---------------------------------------------------------------------------
    if (existsSync(EXTERNAL_EXTENSIONS_DIR)) {
      const resolver = new ExternalDependencyResolver({ coreProjectDir: PROJECT_DIR });
      const extGlob = new Bun.Glob("*/index.ts");
      const extensionSubdirs: string[] = [];

      for await (const match of extGlob.scan({ cwd: EXTERNAL_EXTENSIONS_DIR, onlyFiles: true })) {
        const dirName = match.split("/")[0];
        if (dirName) {
          extensionSubdirs.push(join(EXTERNAL_EXTENSIONS_DIR, dirName));
        }
      }

      if (extensionSubdirs.length > 0) {
        const results = await resolver.resolveAll(extensionSubdirs);
        const failedNames = new Set<string>();

        for (const result of results) {
          if (result.depsInstalled === false) {
            failedNames.add(result.name);
            log.warn(`Extension "${result.name}" will be skipped: dependency install failed`);
          }
        }

        if (failedNames.size > 0) {
          registry.setSkipExtensions(failedNames);
        }
      }
    }

    // ---------------------------------------------------------------------------
    // Create core queues
    // ---------------------------------------------------------------------------
    const { agentQueue, chatQueue, resolveSkill, getExtensionTools } = createCoreQueues({
      registry,
      openaiApiKey,
      getSelectedModel,
      // Per-job identity: mint a short-lived (1h) internal token bound to the
      // job's initiating user so internal calls authorize as that user.
      mintIdentityToken: (userId: string) => authService.mintInternalToken(userId, 60 * 60 * 1000)?.token ?? null,
    });

    coreQueues.set("agents", agentQueue);
    coreQueues.set("chat", chatQueue);

    // ---------------------------------------------------------------------------
    // Create web server
    // ---------------------------------------------------------------------------
    const {
      app: elysiaApp,
      monitor: monitoring,
      extensionRouter,
    } = await createWebServer({
      agentQueue,
      chatQueue,
      getRegistry: () => registry,
      secretVault,
      variableStore,
      connectionService,
      connectionSignIn,
      authService,
      userStore,
      hitlService,
      taskNotifier,
      portalLaunchers,
      portalUploads,
      portalSubmissions,
      portalSubmissionViews:
        portalLaunchers && portalSubmissions && hitlService
          ? createSubmissionViews({
              launchers: portalLaunchers,
              submissions: portalSubmissions,
              hitl: hitlService,
              files: taskFiles,
            })
          : undefined,
    });

    // Route registry backed by the runtime extension router (served via `/ext/*`),
    // so routes can be (un)registered while the server is already listening.
    const routeRegistry: RouteRegistry = {
      registerRoute(method: HttpMethod, path: string, handler: RouteHandler, options?: RouteOptions) {
        extensionRouter.add(method, path, handler, options);
      },
      unregisterRoute(method: HttpMethod, path: string) {
        extensionRouter.remove(method, path);
      },
    };

    // Open editors refetch the step types, whose connection dropdowns list the connections.
    connectionService.onChange(() => monitoring.broadcast({ type: "extension_schemas_changed", name: "connections" }));

    // Wire lazy deps into the registry so extensions can access them during init
    const registryInitDeps = {
      routeRegistry,
      broadcastFn: (msg: WebSocketMessage) => monitoring.broadcast(msg),
      onQueueCreated: (queue: ManagedQueuePort) => monitoring.addQueues([queue]),
      database: getDb(),
      runAgentFn: createExtensionRunAgent(
        resolveSkill,
        getExtensionTools,
        () => openaiApiKey,
        () => registry.getEventBus(),
      ),
      sessionStore: getSessionStore(getDb()),
      secretVault,
      variableStore,
      connectionService,
      authService,
      userStore,
      hitlService,
      taskNotifier,
      portalApi:
        portalLaunchers && portalSubmissions
          ? createPortalApi({ launchers: portalLaunchers, submissions: portalSubmissions, files: taskFiles })
          : undefined,
    };

    return new AppBootstrap(
      registry,
      agentQueue,
      chatQueue,
      monitoring,
      elysiaApp,
      registryInitDeps,
      authService,
      portalUploads,
    );
  }

  /**
   * Starts the application: wires runtime dependencies, initializes extensions,
   * starts the web server, and registers lifecycle hooks.
   */
  async start(): Promise<void> {
    // ---------------------------------------------------------------------------
    // Register uncaught exception handler
    // ---------------------------------------------------------------------------
    process.on("uncaughtException", (err) => {
      if (this.isShuttingDown) {
        log.debug("Ignoring exception during shutdown:", err.message);
        return;
      }
      log.error("Uncaught Exception:", err, err.stack);
    });

    // ---------------------------------------------------------------------------
    // Initialize extensions (deps passed directly - no lazy resolution needed)
    // ---------------------------------------------------------------------------
    await this.registry.initializeAll(this.registryInitDeps);

    // Wire workflow run and session cleanup when jobs are cleaned from the
    // queue monitor. Extracts workflowRunId and sessionId from cached job entries
    // before eviction.
    const sessionStore = getSessionStore(getDb());

    // Workflow step jobs clean together with their run (the workflows
    // extension decides from the run's status; see workflowRunHooks.ts).
    // Non-workflow jobs clean by the normal rule (own state === clean type).
    this.monitor.setCleanGuard((job, cleanType) =>
      job.workflowRunId ? workflowRunCleanDecision(job.workflowRunId, cleanType) : "default",
    );

    // Runs without a job are not found through the removed jobs.
    this.monitor.setOnAfterClean(cleanWorkflowRunsWithoutJobs);

    this.monitor.setOnBeforeJobsRemoved((jobIds, getCachedJob) => {
      // Map each affected workflow run to its name (for the removal broadcast).
      const runNames = new Map<string, string | undefined>();
      const sessionIds = new Set<string>();
      for (const jobId of jobIds) {
        const cached = getCachedJob(jobId);
        if (cached?.workflowRunId && !runNames.has(cached.workflowRunId)) {
          runNames.set(cached.workflowRunId, cached.workflowName);
        }
        if (cached?.sessionId) {
          sessionIds.add(cached.sessionId);
        }
      }
      // The runs' signals, timers, tasks, and records go with their jobs
      // (the same teardown as deleting a run).
      forgetWorkflowRuns(runNames);
      // Delete associated sessions (and their messages) for cleaned jobs, but
      // preserve chat conversations - only non-chat sessions are removed.
      if (sessionIds.size > 0) {
        deleteNonChatSessions(sessionStore, sessionIds);
      }
    });

    // ---------------------------------------------------------------------------
    // Start external extension directory watcher (hot-load/unload)
    // ---------------------------------------------------------------------------
    // Create the directory so extensions placed later (e.g. by the extension hub) are picked up.
    mkdirSync(EXTERNAL_EXTENSIONS_DIR, { recursive: true });
    this.extensionWatcher = new ExtensionWatcher({
      directory: EXTERNAL_EXTENSIONS_DIR,
      registry: this.registry,
    });
    await this.extensionWatcher.start();
    const watcher = this.extensionWatcher;
    this.registry.setExternalSync((folder) => watcher.requestSync(folder));

    // ---------------------------------------------------------------------------
    // Wire chat event broadcasting
    // ---------------------------------------------------------------------------
    const eventBus = this.registry.getEventBus();
    const chatEventTypes = [
      "message_update",
      "tool_execution_start",
      "tool_execution_end",
      "message_end",
      "agent_end",
    ] as const;

    for (const eventType of chatEventTypes) {
      eventBus.subscribe("__chat_broadcast", eventType, (event) => {
        const chatEvent = mapAgentEventToChatEvent(event);
        if (chatEvent) this.monitor.broadcast(chatEvent);
      });
    }

    // Broadcast chat error events when agent jobs fail
    this.agentQueue.onEvent("failed", async ({ failedReason, job }) => {
      const context = (job?.data as AgentJob | undefined)?.context;
      // A cancelled job was stopped on purpose (the chat's stop button): no error to show.
      if (context?.source === "chat" && context.id && !isCancelReason(failedReason)) {
        const isLLMError = isLLMConnectionError(failedReason);
        this.monitor.broadcast({
          type: "chat_event",
          chatId: context.id,
          event: "error",
          error: isLLMError ? "LLM service unavailable" : failedReason || "Agent processing failed",
        });
      }
    });

    // Broadcast chat error events when chat queue jobs fail
    this.chatQueue.onEvent("failed", async ({ failedReason, job }) => {
      const context = (job?.data as ChatJob | undefined)?.context;
      // A cancelled job was stopped on purpose (the chat's stop button): no error to show.
      if (context?.source === "chat" && context.id && !isCancelReason(failedReason)) {
        const isLLMError = isLLMConnectionError(failedReason);
        this.monitor.broadcast({
          type: "chat_event",
          chatId: context.id,
          event: "error",
          error: isLLMError ? "LLM service unavailable" : failedReason || "Agent processing failed",
        });
      }
    });

    // ---------------------------------------------------------------------------
    // Wire session-to-chat mapping lifecycle
    // ---------------------------------------------------------------------------
    this.chatQueue.onEvent("active", async ({ job }) => {
      const data = job?.data as ChatJob | undefined;
      if (data?.sessionId && data?.context?.id) {
        registerSessionChat(data.sessionId, data.context.id);
      }
    });

    // A finished chat job (done, failed, or cancelled) changed its session:
    // tell the owner's other tabs and devices.
    const notifySessionChanged = createSessionChangeNotifier((event) => this.monitor.broadcast(event));

    this.chatQueue.onEvent("completed", async ({ job }) => {
      const data = job?.data as ChatJob | undefined;
      if (data?.sessionId) {
        unregisterSessionChat(data.sessionId);
        notifySessionChanged(data.sessionId, "response", data.context?.id);
      }
    });

    this.chatQueue.onEvent("failed", async ({ job }) => {
      const data = job?.data as ChatJob | undefined;
      if (data?.sessionId) {
        unregisterSessionChat(data.sessionId);
        notifySessionChanged(data.sessionId, "response", data.context?.id);
      }
    });

    // ---------------------------------------------------------------------------
    // Start listening
    // ---------------------------------------------------------------------------
    startWebServer(this.app, { hostname: WEB_HOST, port: WEB_PORT });

    // ---------------------------------------------------------------------------
    // Periodic log cleanup - purge orphaned entries every 6 hours
    // ---------------------------------------------------------------------------
    startLogPurgeTimer(
      async () => {
        const ids = new Set<string>();
        for (const q of this.getCoreQueues()) {
          for (const job of await q.getAllJobs()) ids.add(job.id);
        }
        for (const q of this.registry.getRegisteredQueues()) {
          for (const job of await q.getAllJobs()) ids.add(job.id);
        }
        return ids;
      },
      { intervalMs: 6 * 60 * 60 * 1000, executeImmediately: true },
    );

    // ---------------------------------------------------------------------------
    // Periodic session cleanup - purge stale non-chat sessions every 6 hours.
    // Sessions idle for more than 7 days are removed; chat sessions are excluded
    // because the server cannot know whether the browser still holds them.
    // ---------------------------------------------------------------------------
    startSessionPurgeTimer(getSessionStore(getDb()), {
      intervalMs: 6 * 60 * 60 * 1000,
      maxAgeMs: 7 * 24 * 60 * 60 * 1000,
      excludeSources: ["chat"],
      executeImmediately: true,
    });

    // ---------------------------------------------------------------------------
    // Periodic auth-token cleanup - remove expired login and internal (per-job)
    // session tokens from user_sessions every hour.
    // ---------------------------------------------------------------------------
    this.authService.startPurgeTimer(
      60 * 60 * 1000,
      (err) => log.warn("Expired auth session purge failed:", err),
      (count) => {
        if (count > 0) log.info(`Purged ${count} expired auth session(s)`);
      },
    );

    // Portal uploads whose answer was never sent.
    this.portalUploads?.startCleanup();

    // Notify assignees and announce due human tasks; the extensions have registered their
    // channels and subscribed by now.
    this.registryInitDeps.taskNotifier?.start();
    this.registryInitDeps.hitlService?.startReminders();

    // ---------------------------------------------------------------------------
    // Periodic WebSocket revalidation - closes sockets whose token expired or was
    // revoked outside the web routes (e.g. `bun run reset-admin`).
    // ---------------------------------------------------------------------------
    this.monitor.startRevalidationTimer(60 * 1000);

    // ---------------------------------------------------------------------------
    // Graceful shutdown
    // ---------------------------------------------------------------------------
    process.on("SIGTERM", this.shutdown);
    process.on("SIGINT", this.shutdown);
  }

  private getCoreQueues(): ManagedQueuePort[] {
    return [this.agentQueue, this.chatQueue];
  }

  /**
   * Gracefully shuts down all subsystems.
   */
  private shutdown = async () => {
    if (this.isShuttingDown) return;
    this.isShuttingDown = true;

    log.info("Received signal, shutting down...");

    this.registryInitDeps.hitlService?.stopReminders();
    await this.registryInitDeps.taskNotifier?.stop();

    await this.extensionWatcher?.stop();
    await this.registry.shutdownAll();
    await Promise.all(this.getCoreQueues().map((q) => q?.close()));
    shutdownManager();
    stopSessionPurgeTimer();
    this.authService.stopPurgeTimer();
    this.portalUploads?.stopCleanup();
    this.monitor.stopRevalidationTimer();
    closeLogStore();
    closeDb();

    process.exit(0);
  };
}
