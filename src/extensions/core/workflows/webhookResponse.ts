/**
 * The `webhook-response` step: lets a workflow answer the webhook call that
 * started it. Holds the step type handler, the receiving side that starts the
 * workflows of a call and waits for the answer, and the advisory warnings about designs in which the caller
 * gets no useful answer.
 *
 * @module
 */

import { formatValidationErrors } from "@ext/sdk";
import type { StepExecutionContext, StepTypeHandler } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { ReceivedWebhookCall, WebhookWorkflows } from "@src/web/webhookWorkflows";
import type { TemplateWarning } from "./dagTemplateValidation";
import { definitionTopology } from "./definitionTopology";
import type { DagWorkflowDefinition } from "./schemas";
import { answerCall, callState, openCall, waitForCall } from "./webhookCalls";

/** The step type name. */
export const WEBHOOK_RESPONSE_STEP = "webhook-response";

/**
 * Response headers a step cannot set: the server manages the connection, and
 * the others would reach beyond this one answer, because it is served from
 * the same origin as the Palim UI (cookies, stored site data, the sandbox the
 * receiver puts around the body).
 */
const RESERVED_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "content-length",
  "keep-alive",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "clear-site-data",
  "content-security-policy",
  "set-cookie",
  "strict-transport-security",
  "x-content-type-options",
]);

/** TypeBox schema for the webhook-response step configuration. */
const WebhookResponseConfigSchema = Type.Object({
  status: Type.Optional(
    Type.Integer({
      title: "Status Code",
      description: "HTTP status code of the response.",
      default: 200,
      minimum: 200,
      maximum: 599,
    }),
  ),
  headers: Type.Optional(
    Type.Record(Type.String(), Type.String(), {
      title: "Headers",
      description: "Response headers (key-value). Values support {{template}} expressions.",
    }),
  ),
  body: Type.Optional(
    Type.String({
      title: "Body",
      description: "Response body. Supports {{template}} expressions.",
      multiline: true,
    }),
  ),
});

/**
 * The content type of a body for which the step sets none.
 *
 * @param body - The resolved body
 * @returns The JSON type when the body is valid JSON, otherwise plain text
 */
function defaultContentType(body: string): string {
  try {
    JSON.parse(body);
    return "application/json";
  } catch {
    return "text/plain; charset=utf-8";
  }
}

/**
 * Creates the `webhook-response` step type handler.
 *
 * @returns The handler (without `docs`)
 */
export function createWebhookResponseHandler(): StepTypeHandler {
  return {
    schema: WebhookResponseConfigSchema,
    outputSchema: Type.Object({
      answered: Type.Boolean({
        description: "Whether this step answered the call. False when no webhook call waits or another step was first.",
      }),
      status: Type.Number({ description: "HTTP status code." }),
      headers: Type.Record(Type.String(), Type.String(), { description: "Response headers." }),
      body: Type.String({ description: "Response body." }),
    }),
    label: "Webhook Response",
    description:
      "Answers the webhook call that started the workflow. The caller waits for this step; the workflow then continues.",
    icon: "ArrowBendUpLeftIcon",

    async execute(stepDef: Record<string, unknown>, ctx: StepExecutionContext) {
      const { slug: _slug, type: _type, outputSchema: _os, ...configFields } = stepDef;
      if (!Value.Check(WebhookResponseConfigSchema, configFields)) {
        throw new Error(
          `Invalid ${WEBHOOK_RESPONSE_STEP} step configuration: ${formatValidationErrors(WebhookResponseConfigSchema, configFields)}`,
        );
      }
      const config = configFields as { status?: number; headers?: Record<string, string>; body?: string };

      const resolve = async (text: string, field: string) => {
        const { resolved, warnings } = await ctx.resolveTemplate(text);
        for (const w of warnings) await ctx.jobLog(`Warning (${field}): ${w}`);
        return resolved;
      };

      const body = config.body ? await resolve(config.body, "body") : "";
      const headers = new Headers();
      for (const [name, value] of Object.entries(config.headers ?? {})) {
        if (RESERVED_HEADERS.has(name.toLowerCase())) {
          await ctx.jobLog(`Warning: header "${name}" is set by the server and was ignored`);
          continue;
        }
        // Throws on a name or value that is not allowed in HTTP, failing the step.
        headers.set(name, await resolve(value, `headers.${name}`));
      }
      if (body && !headers.has("content-type")) headers.set("content-type", defaultContentType(body));

      const response = { status: config.status ?? 200, headers: Object.fromEntries(headers), body };
      const outcome = ctx.workflowRunId ? answerCall(ctx.workflowRunId, response) : "no-call";
      await ctx.jobLog(
        {
          answered: `Answered the webhook call with ${response.status}`,
          "already-answered": "The webhook call was already answered; this response is not sent",
          "no-call": "No webhook call waits for this run; this response is not sent",
        }[outcome],
      );
      return { answered: outcome === "answered", ...response };
    },
  };
}

/** Slugs of a workflow's `webhook-response` steps. */
function responseSteps(definition: DagWorkflowDefinition): string[] {
  return Object.keys(definition.steps).filter((slug) => definition.steps[slug]?.type === WEBHOOK_RESPONSE_STEP);
}

/**
 * Whether a webhook call that starts this workflow waits for its answer.
 *
 * @param definition - The workflow definition
 * @returns True when it has a `webhook-response` step
 */
export function answersWebhookCalls(definition: DagWorkflowDefinition): boolean {
  return responseSteps(definition).length > 0;
}

/** Dependencies of {@link createWebhookWorkflows}. */
export interface WebhookWorkflowsDeps {
  /** The workflows a call to a webhook starts. */
  workflowsFor(slug: string): DagWorkflowDefinition[];
  /**
   * Starts those workflows. Must not reject, and must pick them before its first `await`.
   *
   * @param call - The received call
   * @param runIds - The run IDs, by workflow name, to use for the workflows that may answer
   */
  dispatch(call: ReceivedWebhookCall, runIds: ReadonlyMap<string, string>): Promise<unknown>;
}

/**
 * Creates the workflows side of the webhook receiver.
 *
 * @param deps - Workflow lookup and dispatch
 * @returns The implementation to register with `registerWebhookWorkflows`
 */
export function createWebhookWorkflows(deps: WebhookWorkflowsDeps): WebhookWorkflows {
  return {
    answers: (slug) => deps.workflowsFor(slug).some(answersWebhookCalls),

    async receive(call) {
      const answering = deps.workflowsFor(call.slug).filter(answersWebhookCalls);
      const runIds = new Map(answering.map((wf) => [wf.name, crypto.randomUUID() as string]));
      const ids = [...runIds.values()];
      const [runId] = ids;
      if (runId === undefined) {
        // Nothing to wait for: the caller is told right away that the call was accepted.
        void deps.dispatch(call, runIds);
        return { kind: "accepted" };
      }
      const token = openCall(ids);
      await deps.dispatch(call, runIds);
      return { kind: "call", token, runId, state: await waitForCall(token, ids, call.timeoutMs, call.signal) };
    },

    status: callState,
  };
}

/**
 * Warns about `webhook-response` steps that answer nobody, or too late:
 * - the workflow has no webhook trigger
 * - a `waitFor` or `humanTask` step comes before it, so callers usually reach the time limit
 * - another active workflow on the same webhook answers too, and only the first answer is sent
 *
 * @param definition - The workflow definition to check
 * @param autoStartable - The workflows that may start on their own
 * @returns The warnings, on the response steps
 */
export function getWebhookResponseWarnings(
  definition: DagWorkflowDefinition,
  autoStartable: Iterable<DagWorkflowDefinition>,
): TemplateWarning[] {
  const slugs = responseSteps(definition);
  if (slugs.length === 0) return [];
  const { trigger } = definition;
  const warn = (stepSlug: string, message: string): TemplateWarning => ({ stepSlug, field: "type", message });

  if (trigger.type !== "webhook") {
    return slugs.map((slug) =>
      warn(slug, `No caller gets this response: the workflow's trigger is "${trigger.type}", not "webhook".`),
    );
  }

  const topology = definitionTopology(definition);
  const warnings: TemplateWarning[] = [];
  for (const slug of slugs) {
    const pause = [...topology.ancestors(slug)].find((s) =>
      ["waitFor", "humanTask"].includes(topology.typeOf(s) ?? ""),
    );
    if (pause) {
      warnings.push(
        warn(
          slug,
          `Step "${pause}" waits before this response. If that takes longer than the webhook's response timeout, the caller gets a 202 with a status URL instead.`,
        ),
      );
    }
  }
  const others = [...autoStartable].filter(
    (wf) =>
      wf.name !== definition.name &&
      wf.trigger.type === "webhook" &&
      wf.trigger.ref === trigger.ref &&
      answersWebhookCalls(wf),
  );
  if (others.length > 0) {
    const names = others.map((wf) => `"${wf.name}"`).join(", ");
    warnings.push(
      ...slugs.map((slug) =>
        warn(slug, `The webhook "${trigger.ref}" is also answered by ${names}. The caller gets only the first answer.`),
      ),
    );
  }
  return warnings;
}
