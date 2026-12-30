/**
 * Workflows extension - enables DAG job pipelines defined in JSON5.
 *
 * Exposes:
 * - `GET    /ext/workflows`              - list loaded workflow definitions
 * - `GET    /ext/workflows/:name`        - get a single workflow definition
 * - `GET    /ext/workflows/meta/groups`  - distinct workflow group names (editor suggestions)
 * - `PUT    /ext/workflows/:name`        - update an existing workflow definition and approve it
 * - `POST   /ext/workflows/:name/approve` - approve the definition in the file
 * - `POST   /ext/workflows/:name/discard` - write the approved version back to the file
 * - `PATCH  /ext/workflows/:name/auto-start` - switch automatic starts on or off
 * - `PATCH  /ext/workflows/:name/group`  - move a workflow to another group (or ungroup it)
 * - `POST   /ext/workflows/run/:name`    - run the approved version (`?workingCopy=true`: the file)
 * - `GET    /ext/workflows/runs/:runId`  - get run status with per-step states
 * - `GET    /ext/workflows/runs/:runId/logs` - get per-step execution logs
 * - `POST   /ext/workflows/runs/:runId/rerun` - start a new run of a finished run with its trigger payload
 * - `POST   /ext/workflows/runs/:runId/steps/:slug/signal` - deliver a signal to a waiting step of a run
 * - `POST   /ext/workflows/signals/:signalId` - deliver a signal by signal ID
 * - `POST   /ext/workflows/runs/:runId/cancel` - cancel an active run (it ends failed and stays listed)
 * - `DELETE /ext/workflows/runs/:runId`  - delete a finished run with its jobs and logs
 * - `DELETE /ext/workflows/:name`        - delete a workflow definition (removes JSON5 file)
 *
 * Workflow definitions are loaded from `WORK_DIR/workflows/*.json5` at startup.
 * Steps execute as a DAG: fan-out (parallel) and join (convergence) are supported.
 *
 * State is encapsulated in a factory function so each call to
 * {@link createExtension} produces an isolated instance.
 */

import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { AgentEvent } from "@earendil-works/pi-agent-core";
import type { Extension, ExtensionContext, ExtensionManifest, Logger, WorkflowDispatchResult } from "@ext/types";
import { setDefaultTimeZone } from "@shared/templateFunctions";
import type { WorkflowLoadError } from "@shared/workflows";
import { PORTAL_PUBLIC_URL, WORKFLOW_TIMEZONE } from "@src/config";
import { setTriggerFireFn, setWorkflowDispatchFn, setWorkflowNamesFn } from "@src/extensions/engine/extensionContext";
import { resolveAmbientUserId } from "@src/utils/fetch";
import { registerTriggerOwnerCounter } from "@src/web/triggerOwnership";
import { registerWebhookWorkflows } from "@src/web/webhookWorkflows";
import { registerWorkflowRunHooks } from "@src/web/workflowRunHooks";
import type { FSWatcher } from "chokidar";
import { adoptExistingWorkflows, describeApproval, getBinding } from "./approvalStore";
import { workflowsForTrigger } from "./autoStart";
import { createDagEmitHandler } from "./dagEmitHandler";
import type { DagStepJobData } from "./dagEngine";
import { loadDagWorkflowFiles, loadSingleWorkflow } from "./dagLoader";
import { get as getDagRun, initDagRunStore } from "./dagRunStore";
import { createDagStepProcessor } from "./dagWorker";
import { readStepDocs } from "./engineStepTypes";
import { installHumanTaskTriggers } from "./humanTaskTriggers";
import { countPortalWorkflowsRunAs, createPortalLauncherProvider } from "./portalLaunchers";
import { createPortalMessageHandler, PORTAL_MESSAGE_STEP } from "./portalMessage";
import { registerWorkflowPresentTypes } from "./presentTypes";
import { createReloadScheduler, type ReloadScheduler } from "./reloadScheduler";
import { registerWorkflowRoutes } from "./routes";
import type { DagWorkflowDefinition } from "./schemas";
import { initSignalStore } from "./signalStore";
import { createStartSelection } from "./startSelection";
import { STEPS_QUEUE_OPTIONS } from "./stepJobs";
import { initWebhookCallStore } from "./webhookCalls";
import { createWebhookResponseHandler, createWebhookWorkflows, WEBHOOK_RESPONSE_STEP } from "./webhookResponse";
import { createWorkflowAnalyzer } from "./workflowAnalysis";
import { watchWorkflowDir } from "./workflowDirWatcher";
import { createWorkflowFileIndex, type WorkflowFileIndex } from "./workflowFileIndex";
import { createWorkflowRuns, type WorkflowRuns } from "./workflowRuns";

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

const manifest = {
  name: "workflows",
  version: "5.0.0",
  description: "DAG job pipelines defined in JSON5",
  dependencies: [],
  core: true,
  ui: {
    navigation: [
      {
        label: "Workflows",
        route: "/workflows",
        icon: "FlowArrowIcon",
        order: 50,
        badgeKey: "workflowCount",
        iconColor: "text-violet-500 dark:text-violet-300",
      },
    ],
  },
} satisfies ExtensionManifest;

/**
 * Creates a fresh Workflows extension instance with its own encapsulated state.
 *
 * @returns An {@link Extension} object ready to be loaded by the registry
 */
export function createExtension(): Extension {
  let logger: Logger;
  /** Tracks which file defines which workflow, for single-file reloads (created with the logger). */
  let fileIndex: WorkflowFileIndex;

  /** The definitions in the workflow files, approved or not, keyed by name. */
  const store = new Map<string, DagWorkflowDefinition>();

  /** Mutable extension state. */
  const state: {
    watcher: FSWatcher | null;
    reloads: ReloadScheduler | null;
    workflowsDir: string;
    runs: WorkflowRuns | null;
    uninstallRunHooks: (() => void) | null;
    uninstallWebhooks: (() => void) | null;
    uninstallPortal: (() => void) | null;
    uninstallTaskTriggers: (() => void) | null;
    uninstallPresentTypes: (() => void) | null;
  } = {
    watcher: null,
    reloads: null,
    workflowsDir: "",
    runs: null,
    uninstallRunHooks: null,
    uninstallWebhooks: null,
    uninstallPortal: null,
    uninstallTaskTriggers: null,
    uninstallPresentTypes: null,
  };

  /** Reloads one workflow file into the store, or removes its workflow when the file is gone or invalid. */
  async function reloadFile(filename: string) {
    const filePath = path.join(state.workflowsDir, filename);
    let error: WorkflowLoadError | undefined;
    const definition = (await Bun.file(filePath).exists())
      ? await loadSingleWorkflow(filePath, logger, (e) => {
          error = e;
        })
      : null;
    fileIndex.applyFile(filename, definition, error);
  }

  /** Scans the workflows directory and replaces the store and the load errors with the result. */
  async function scanAll() {
    const errors: WorkflowLoadError[] = [];
    const loaded = await loadDagWorkflowFiles(state.workflowsDir, logger, (e) => errors.push(e));
    fileIndex.replaceAll(loaded, errors);
  }

  /** Reloads all workflow files from disk, replacing the store. */
  async function reloadAll() {
    await scanAll();
    logger.info(`Reloaded ${store.size} workflow definition(s)`);
  }

  return {
    manifest,

    async initialize(ctx: ExtensionContext) {
      logger = ctx.log;
      fileIndex = createWorkflowFileIndex(store, logger);
      setDefaultTimeZone(WORKFLOW_TIMEZONE || null);

      // Initialize data stores with the shared database instance
      initDagRunStore(ctx.db);
      initSignalStore(ctx.db);
      initWebhookCallStore(ctx.db);

      // Load workflow definitions
      state.workflowsDir = path.join(ctx.paths.work, "workflows");
      await mkdir(state.workflowsDir, { recursive: true });

      await scanAll();
      logger.info(`Loaded ${store.size} workflow definition(s)`);
      const adopted = adoptExistingWorkflows(store.values());
      if (adopted) logger.info(`Took over ${adopted} existing workflow(s) as approved`);
      const selection = createStartSelection(store, (name) => fileIndex.loadErrorFor(name));

      // The steps queue is handed only to the run lifecycle, which owns its jobs.
      const stepsQueue = ctx.queues.create<DagStepJobData>(
        "steps",
        createDagStepProcessor({
          ctx,
          emitEvent: (event: AgentEvent, jobId: string, jobData: DagStepJobData) => {
            ctx.events.emit({
              ...event,
              context: {
                source: "workflows",
                id: jobData.workflowRunId,
                jobId,
                workflowName: jobData.workflowName,
                stepSlug: jobData.stepSlug,
              },
            });
          },
          log: logger,
          getStepHandler: (type) => ctx.stepTypes.get(type),
        }),
        STEPS_QUEUE_OPTIONS,
      );

      const hitl = ctx.internal?.hitl;
      const portal = ctx.internal?.portal;
      const runs = createWorkflowRuns({
        stepsQueue,
        flowProducer: ctx.queues.getFlowProducer(),
        sessionFactory: { create: (opts) => ctx.sessions.create(opts) },
        log: logger,
        broadcast: (message) => ctx.messaging.broadcast(message),
        emitEvent: (event) => ctx.events.emit(event),
        getWorkflowDefinition: (name) => store.get(name),
        selectManualStart: selection.forManualStart,
        hitl,
        variables: ctx.internal?.variables,
        portal,
      });
      state.runs = runs;
      // Runs whose step job a restart lost would otherwise stay "running" forever.
      try {
        const recovered = await runs.recoverInterrupted();
        if (recovered > 0) logger.warn(`Failed ${recovered} workflow run(s) interrupted by a restart`);
      } catch (err) {
        logger.error("Failed to recover workflow runs interrupted by a restart:", err);
      }
      // The host's queue clean asks the run lifecycle instead of reading the stores.
      state.uninstallRunHooks = registerWorkflowRunHooks(runs);

      // Register the DAG emit step type handler
      ctx.stepTypes.register("emit", {
        ...createDagEmitHandler({ coordinatorDeps: runs.coordinatorDeps }),
        docs: await readStepDocs("emit"),
      });
      ctx.stepTypes.register(WEBHOOK_RESPONSE_STEP, {
        ...createWebhookResponseHandler(),
        docs: await readStepDocs(WEBHOOK_RESPONSE_STEP),
      });

      // Register the dispatch function so all extension contexts can use ctx.workflows.dispatch()
      setWorkflowDispatchFn(async (name, payload) => {
        const wf = selection.forDispatch(name);
        // Runs started from within a user's job (e.g. a `start-workflow` step or
        // an agent tool) inherit that user as initiator, so they stay scoped to
        // them instead of becoming unowned runs visible to everyone.
        return runs.start(wf, payload, resolveAmbientUserId());
      });

      // Workflows with a `portal` trigger are offered in the portal and run as
      // the operator bound to them on save.
      if (portal) {
        ctx.stepTypes.register(PORTAL_MESSAGE_STEP, {
          ...createPortalMessageHandler(portal),
          docs: await readStepDocs(PORTAL_MESSAGE_STEP),
        });
        const unregisterProvider = portal.registerLauncherProvider(
          createPortalLauncherProvider(selection, (wf, payload, initiatorUserId, runId) =>
            runs.start(wf, payload, initiatorUserId, { runId }),
          ),
        );
        const unregisterCounter = registerTriggerOwnerCounter("portal workflow", (userId) =>
          countPortalWorkflowsRunAs(store, userId),
        );
        state.uninstallPortal = () => {
          unregisterProvider();
          unregisterCounter();
        };
      }

      // Chat cards for workflows and runs (the sandbox program `present`).
      state.uninstallPresentTypes = registerWorkflowPresentTypes({
        getWorkflow: (name) => store.get(name),
        loadErrorFor: (name) => fileIndex.loadErrorFor(name),
        stateOf: (wf) => {
          const binding = getBinding(wf.name);
          return { approval: describeApproval(wf, binding).state, autoStart: binding.autoStart };
        },
        getRun: getDagRun,
        reloadWorkflow: (name) => reloadFile(`${name}.json5`),
      });

      // Expose the loaded workflow names so other extensions (e.g. core-wf-steps)
      // can populate editor dropdowns and validate workflow references. Reads the
      // live in-memory store, so it stays current across hot-reloads.
      setWorkflowNamesFn(() => [...store.keys()]);

      // Watch for file changes and hot-reload (debounced; every changed file in a burst is reloaded)
      state.reloads = createReloadScheduler({
        delayMs: 300,
        reloadFile,
        reloadAll,
        onReloaded: () => ctx.messaging.broadcast({ type: "workflow_reload" }),
        onError: (err) => logger.error("Failed to reload workflows:", err),
      });
      try {
        state.watcher = await watchWorkflowDir(
          state.workflowsDir,
          (filename) => {
            logger.debug(`Workflow file changed: ${filename}`);
            state.reloads?.schedule(filename);
          },
          (err) => logger.error("Workflow watcher error:", err),
        );
        logger.info(`Watching ${state.workflowsDir} for workflow changes`);
      } catch (err) {
        logger.warn("Could not start workflow file watcher:", err);
      }

      // --- Shared trigger handlers ---

      /**
       * Matches a trigger event against the workflows that may start on their own
       * and starts the approved version of the matching ones.
       *
       * @param triggerType - The workflow trigger type to match
       * @param slug - The event slug to match against workflow `trigger.ref` (undefined: every workflow of the type)
       * @param payload - The trigger payload
       * @param sourceLabel - Human-readable label for log messages
       * @param initiatorUserId - User the runs are attributed to
       * @param runIds - IDs for the runs of some of the workflows, by workflow name, when they must be known in advance
       * @returns The started runs
       */
      async function matchAndDispatch(
        triggerType: string,
        slug: string | undefined,
        payload: unknown,
        sourceLabel: string,
        initiatorUserId?: string,
        runIds?: ReadonlyMap<string, string>,
      ): Promise<WorkflowDispatchResult[]> {
        const source = slug === undefined ? sourceLabel : `${sourceLabel} "${slug}"`;
        const started: WorkflowDispatchResult[] = [];
        for (const wf of workflowsForTrigger(selection.autoStartable(), triggerType, slug)) {
          try {
            const result = await runs.start(wf, payload, initiatorUserId, { runId: runIds?.get(wf.name) });
            started.push(result);
            logger.info(`${source} triggered workflow "${wf.name}" -> run ${result.workflowRunId}`);
          } catch (err) {
            logger.error(`Failed to dispatch workflow "${wf.name}" for ${source}:`, err);
          }
        }
        return started;
      }

      // Trigger types registered by extensions start their workflows here
      // (`ctx.triggerTypes.fire`). Runs started from within a user's job or
      // request inherit that user unless the extension names one.
      setTriggerFireFn((type, payload, options) =>
        matchAndDispatch(
          type,
          options.hasRefs ? options.ref : undefined,
          payload,
          `Trigger "${type}"`,
          options.initiatorUserId ?? resolveAmbientUserId(),
        ),
      );

      // New and due human tasks start the workflows that notify people about them.
      if (hitl) {
        state.uninstallTaskTriggers = installHumanTaskTriggers({
          triggerTypes: ctx.triggerTypes,
          hitl,
          getWorkflowDefinition: (name) => store.get(name),
          portalUrl: PORTAL_PUBLIC_URL,
          log: logger,
        });
      }

      // Webhook calls come in directly, not as an event: a workflow may answer them.
      state.uninstallWebhooks = registerWebhookWorkflows(
        createWebhookWorkflows({
          workflowsFor: (slug) => workflowsForTrigger(selection.autoStartable(), "webhook", slug),
          dispatch: ({ slug, payload, initiatorUserId }, runIds) =>
            matchAndDispatch("webhook", slug, payload, "Webhook", initiatorUserId, runIds),
        }),
      );

      ctx.events.on("filewatcher:detected", async (event) => {
        const slug = event.context?.slug as string | undefined;
        if (!slug) return;
        const initiatorUserId = event.context?.initiatorUserId as string | undefined;
        await matchAndDispatch("filewatcher", slug, event.context, "File watcher", initiatorUserId);
      });

      ctx.events.on("scheduler:fired", async (event) => {
        const slug = event.context?.slug as string | undefined;
        if (!slug) return;
        const initiatorUserId = event.context?.initiatorUserId as string | undefined;
        await matchAndDispatch("schedule", slug, event.context, "Schedule", initiatorUserId);
      });

      // --- Routes ---

      registerWorkflowRoutes({
        ctx,
        logger,
        store,
        selection,
        loadErrors: fileIndex,
        workflowsDir: state.workflowsDir,
        runs,
        hitlEnabled: hitl !== undefined,
        scheduleReload: (filename) => state.reloads?.schedule(filename),
        analyzeWorkflow: createWorkflowAnalyzer(ctx, selection),
      });
    },

    async shutdown() {
      setTriggerFireFn(undefined);
      if (state.watcher) {
        await state.watcher.close();
        state.watcher = null;
      }
      state.reloads?.cancel();
      state.reloads = null;
      state.uninstallRunHooks?.();
      state.uninstallRunHooks = null;
      state.uninstallWebhooks?.();
      state.uninstallWebhooks = null;
      state.runs?.dispose();
      state.runs = null;
      state.uninstallPortal?.();
      state.uninstallPortal = null;
      state.uninstallTaskTriggers?.();
      state.uninstallTaskTriggers = null;
      state.uninstallPresentTypes?.();
      state.uninstallPresentTypes = null;
      store.clear();
    },
  };
}

const defaultInstance = createExtension();
export default defaultInstance;
