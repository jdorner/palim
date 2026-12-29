/**
 * Error Workflow extension - watches job failures across queues and workflow
 * steps and starts every workflow whose trigger is "Job failed" for each one.
 *
 * Subscribes to queue "failed" events and "workflow:step_failed" domain events
 * and fires its {@link JOB_FAILED_TRIGGER} trigger type, so the workflows
 * decide what happens (analysis, notification, ticket). A circuit breaker
 * prevents infinite recursion: step failures of runs this extension started
 * are ignored. State is encapsulated in a factory function so each call to
 * {@link createExtension} produces an isolated instance.
 */

import type { Extension, ExtensionContext, ExtensionManifest, Logger } from "@ext/types";
import { type Static, Type } from "@sinclair/typebox";

/** Trigger type the extension fires for every failure. */
export const JOB_FAILED_TRIGGER = "job-failed";

/** Default set of monitored sources. */
const DEFAULT_MONITORED_SOURCES: string[] = ["agents", "workflows"];

/** Maximum number of log entries forwarded to the workflows. */
const MAX_LOG_ENTRIES = 30;

/** How many started runs the circuit breaker remembers. */
const MAX_TRACKED_RUNS = 1000;

/** Dynamic item provider for the "Monitored Queues" multiselect. */
const QUEUE_NAMES_PROVIDER = "error-workflow-queue-names";

/** Payload schema of the {@link JOB_FAILED_TRIGGER} trigger (`{{trigger.payload}}`). */
export const JobFailedPayloadSchema = Type.Object({
  source: Type.String({
    description: 'Monitored source the failure came from (e.g. "agents", "converter", "workflows")',
  }),
  queueName: Type.String({ description: "Queue of the failed job" }),
  failedJobId: Type.String({ description: "ID of the failed job" }),
  failedReason: Type.String({ description: "Error message" }),
  failedAt: Type.String({ description: "ISO timestamp of the failure" }),
  jobLogs: Type.Array(Type.Object({ message: Type.String(), timestamp: Type.Number() }), {
    description: "Most recent log entries of the failed job (at most 30; empty for workflow steps)",
  }),
  workflow: Type.Union(
    [
      Type.Object({
        workflowRunId: Type.String({ description: "Run of the failed step" }),
        workflowName: Type.String({ description: "Workflow of the failed step" }),
        stepSlug: Type.String({ description: "Slug of the failed step" }),
      }),
      Type.Null(),
    ],
    { description: "The failed workflow step, or null for a failed job of a queue" },
  ),
});

/** Payload of the {@link JOB_FAILED_TRIGGER} trigger. */
export type JobFailedPayload = Static<typeof JobFailedPayloadSchema>;

/** Reference for workflow authors, shown by `workflow trigger-types job-failed`. */
const JOB_FAILED_TRIGGER_DOCS = `Fires once for every failed job in a monitored source (the error-workflow setting "Monitored Queues": by default agent jobs and workflow steps). Every workflow with this trigger that is approved and has automatic starts on is started. Failures of runs this trigger started never fire it again, so a failing error workflow cannot start itself in a loop.

Payload (\`trigger.payload\`):

- \`source\`: monitored source (\`agents\`, \`chat\`, \`workflows\`, or an extension name)
- \`queueName\`, \`failedJobId\`, \`failedReason\`, \`failedAt\` (ISO timestamp)
- \`jobLogs\`: last log entries \`{ message, timestamp }\` of the failed job (empty for workflow steps)
- \`workflow\`: \`{ workflowRunId, workflowName, stepSlug }\` for a failed workflow step, else null

Example agent prompt: \`A job failed in {{trigger.payload.queueName}}: {{trigger.payload.failedReason}}. Find the cause (read only) and write a report.\`
`;

/** A failure handler subscribed to one queue. */
interface QueueSubscription {
  queueName: string;
  handler: (data: { jobId: string; failedReason?: string }) => void;
}

const manifest = {
  name: "error-workflow",
  version: "1.1.0",
  description: "Starts workflows with the trigger Job failed for every failed job or workflow step",
  dependencies: ["workflows"],
  settingsSchema: Type.Object({
    monitoredQueues: Type.Array(Type.String(), {
      title: "Monitored Queues",
      description: "Sources to monitor for job failures",
      default: DEFAULT_MONITORED_SOURCES,
      availableItems: ["agents", "chat", "workflows"],
      dynamicItems: QUEUE_NAMES_PROVIDER,
    }),
  }),
} satisfies ExtensionManifest;

/**
 * Creates a fresh Error Workflow extension instance with its own encapsulated state.
 *
 * @returns An {@link Extension} object ready to be loaded by the registry
 */
export function createExtension(): Extension {
  let logger: Logger;
  const mutableState: {
    /** Registered failure handlers per queue, keyed by source, for unsubscription. */
    failureHandlers: Map<string, QueueSubscription[]>;
    /** Whether workflow step failures are being monitored. */
    monitorWorkflows: boolean;
    /** Extension context reference for shutdown cleanup. */
    ctx: ExtensionContext | null;
    /** Runs started by the trigger (oldest first), for the circuit breaker. */
    startedRuns: Set<string>;
  } = {
    failureHandlers: new Map(),
    monitorWorkflows: true,
    ctx: null,
    startedRuns: new Set(),
  };

  /**
   * Reads the monitored sources from the settings.
   *
   * @param ctx - Extension context for reading settings
   * @returns The configured sources
   */
  function monitoredSources(ctx: ExtensionContext): string[] {
    return ctx.config.get<string[]>("MONITORED_QUEUES", DEFAULT_MONITORED_SOURCES) ?? [];
  }

  /**
   * Fires the trigger for one failure and remembers the started runs, so their
   * own failures are ignored. Logs and swallows errors so a broken setup never
   * throws into the queue or event bus.
   *
   * @param ctx - Extension context for firing the trigger
   * @param payload - Failure context passed as trigger payload
   */
  async function fireTrigger(ctx: ExtensionContext, payload: JobFailedPayload): Promise<void> {
    try {
      const runs = await ctx.triggerTypes.fire(JOB_FAILED_TRIGGER, payload);
      for (const { workflowRunId } of runs) {
        mutableState.startedRuns.add(workflowRunId);
        if (mutableState.startedRuns.size > MAX_TRACKED_RUNS) {
          const oldest = mutableState.startedRuns.values().next().value;
          if (oldest !== undefined) mutableState.startedRuns.delete(oldest);
        }
      }
      if (runs.length === 0) {
        logger.debug(
          `No workflow uses the ${JOB_FAILED_TRIGGER} trigger, ignoring failure of job ${payload.failedJobId}`,
        );
      } else {
        logger.info(
          `Started ${runs.length} workflow run(s) for failed job ${payload.failedJobId} from "${payload.queueName}"`,
        );
      }
    } catch (err) {
      logger.error(`Could not fire the ${JOB_FAILED_TRIGGER} trigger for job ${payload.failedJobId}:`, err);
    }
  }

  /**
   * Handles a job failure event from a monitored queue.
   * Gathers the job logs and starts the error workflow.
   *
   * @param ctx - Extension context for accessing job logs
   * @param source - Monitored source name
   * @param queueName - Name of the queue that emitted the failure
   * @param jobId - ID of the failed job
   * @param failedReason - Error message
   */
  async function handleQueueFailure(
    ctx: ExtensionContext,
    source: string,
    queueName: string,
    jobId: string,
    failedReason: string,
  ): Promise<void> {
    let jobLogs: JobFailedPayload["jobLogs"] = [];
    try {
      jobLogs = (await ctx.queues.getJobLogs(queueName, jobId)).logs.slice(-MAX_LOG_ENTRIES);
    } catch (err) {
      logger.warn(`Could not read logs of failed job ${jobId} from "${queueName}":`, err);
    }

    await fireTrigger(ctx, {
      source,
      queueName,
      failedJobId: jobId,
      failedReason,
      failedAt: new Date().toISOString(),
      jobLogs,
      workflow: null,
    });
  }

  return {
    manifest,

    async initialize(ctx: ExtensionContext) {
      logger = ctx.log;
      mutableState.ctx = ctx;

      // --- Trigger type ---
      ctx.triggerTypes.register(JOB_FAILED_TRIGGER, {
        label: "Job failed",
        description: "Fires for every failed job or workflow step in the monitored queues.",
        outputSchema: JobFailedPayloadSchema,
        docs: JOB_FAILED_TRIGGER_DOCS,
        pausedReason: () =>
          monitoredSources(ctx).length === 0
            ? "No queues are selected under Monitored Queues in the error-workflow settings: the workflow does not start"
            : null,
      });

      // --- Dynamic settings provider ---
      // Populates the "Monitored Queues" multiselect with all available queue
      // sources at request time.
      ctx.dynamicItems.register(QUEUE_NAMES_PROVIDER, () => [
        ...new Set(ctx.queues.names().map((name) => name.split(":")[0] ?? name)),
      ]);

      // --- Queue failure subscriptions ---
      /**
       * Resolve a short source name to the actual queue name(s) to subscribe to.
       * Core queues ("agents", "chat") map directly. Extension names (e.g. "converter")
       * map to all queues prefixed with that name (e.g. "converter:jobs").
       */
      function resolveQueueNames(source: string): string[] {
        if (source === "agents" || source === "chat") return [source];
        return ctx.queues.names().filter((name) => name.startsWith(`${source}:`));
      }

      /**
       * Subscribe to failure events on queues matching the given source and track the handler.
       */
      function subscribeSource(source: string): void {
        if (mutableState.failureHandlers.has(source)) return;
        const queueNames = resolveQueueNames(source);
        if (queueNames.length === 0) {
          logger.debug(`No queues found for source "${source}", skipping subscription`);
          return;
        }
        // One handler per queue so job logs are read from the queue that failed
        const subscriptions = queueNames.map((queueName) => {
          const handler = ({ jobId, failedReason }: { jobId: string; failedReason?: string }) => {
            if (ctx.isEnabled()) {
              void handleQueueFailure(ctx, source, queueName, jobId, failedReason ?? "Unknown error");
            }
          };
          ctx.queues.onEvent(queueName, "failed", handler);
          return { queueName, handler };
        });
        mutableState.failureHandlers.set(source, subscriptions);
        logger.debug(`Subscribed to failures on source "${source}" (queues: ${queueNames.join(", ")})`);
      }

      /**
       * Unsubscribe from failure events for the given source.
       */
      function unsubscribeSource(source: string): void {
        const subscriptions = mutableState.failureHandlers.get(source);
        if (!subscriptions) return;
        for (const { queueName, handler } of subscriptions) {
          ctx.queues.offEvent(queueName, "failed", handler);
        }
        mutableState.failureHandlers.delete(source);
        logger.debug(`Unsubscribed from failures on source "${source}"`);
      }

      /**
       * Reconcile active subscriptions with the desired set of sources.
       */
      function syncSubscriptions(desired: string[]): void {
        const desiredSet = new Set(desired);

        for (const source of mutableState.failureHandlers.keys()) {
          if (!desiredSet.has(source)) unsubscribeSource(source);
        }
        // "workflows" is handled via the domain event, not a queue subscription
        for (const source of desired) {
          if (source === "workflows") continue;
          subscribeSource(source);
        }

        mutableState.monitorWorkflows = desiredSet.has("workflows");
      }

      syncSubscriptions(monitoredSources(ctx));

      // --- React to settings changes ---
      ctx.events.on("settings:changed", (event) => {
        if (!("extensionName" in event) || event.extensionName !== "error-workflow") return;
        // The engine invalidates the settings cache before this handler runs. Read through
        // ctx.config, not event.values, so an EXT_ERROR_WORKFLOW_MONITORED_QUEUES override keeps winning.
        const sources = monitoredSources(ctx);
        syncSubscriptions(sources);
        logger.info(`Monitored sources updated: [${sources.join(", ")}]`);
      });

      // --- Workflow step failure subscription ---
      ctx.events.on("workflow:step_failed", (event) => {
        if (!mutableState.monitorWorkflows || !ctx.isEnabled()) return;

        const wfCtx = event.context;
        if (!wfCtx) return;

        const workflowName = wfCtx.workflowName as string;

        // Circuit breaker: never react to failures of runs the trigger started
        if (mutableState.startedRuns.has(wfCtx.workflowRunId as string)) {
          logger.warn(`Error workflow "${workflowName}" failed (step ${wfCtx.stepSlug}), not firing the trigger again`);
          return;
        }

        void fireTrigger(ctx, {
          source: "workflows",
          queueName: "workflows:steps",
          failedJobId: wfCtx.jobId as string,
          failedReason: (wfCtx.error as string) || "Unknown workflow step error",
          failedAt: new Date().toISOString(),
          jobLogs: [],
          workflow: {
            workflowRunId: wfCtx.workflowRunId as string,
            workflowName,
            stepSlug: wfCtx.stepSlug as string,
          },
        });
      });
    },

    async shutdown() {
      // Unsubscribe from all queue failure events
      const ctx = mutableState.ctx;
      if (ctx) {
        for (const subscriptions of mutableState.failureHandlers.values()) {
          for (const { queueName, handler } of subscriptions) {
            ctx.queues.offEvent(queueName, "failed", handler);
          }
        }
      }
      mutableState.failureHandlers.clear();
      mutableState.startedRuns.clear();
      mutableState.ctx = null;
    },
  };
}

export default createExtension();
