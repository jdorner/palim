/**
 * The `portal-message` step: tells the person who started the run from the
 * portal something, e.g. what came out of it. They read it on the page of
 * their submission. Holds the step type handler and the advisory warnings
 * about designs in which nobody gets the message.
 *
 * @module
 */

import { formatValidationErrors } from "@ext/sdk";
import type { PortalApi, StepExecutionContext, StepTypeHandler } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import type { TemplateWarning } from "./dagTemplateValidation";
import { guardedReference } from "./humanTask";
import type { DagWorkflowDefinition } from "./schemas";

/** The step type name. */
export const PORTAL_MESSAGE_STEP = "portal-message";

/** TypeBox schema for the portal-message step configuration. */
const PortalMessageConfigSchema = Type.Object({
  message: Type.Optional(
    Type.String({
      title: "Message",
      description: "Text for the person who submitted the form (Markdown). Supports {{template}} expressions.",
      multiline: true,
    }),
  ),
  files: Type.Optional(
    Type.Array(Type.String(), {
      title: "Files",
      description:
        "Files to show: paths in the work directory, or {{template}} expressions that give a path, a file, or a list of them.",
    }),
  ),
});

/** The step's configuration. */
interface PortalMessageConfig {
  message?: string;
  files?: string[];
}

/**
 * Creates the `portal-message` step type handler.
 *
 * @param portal - The portal
 * @returns The handler (without `docs`)
 */
export function createPortalMessageHandler(portal: Pick<PortalApi, "sendMessage">): StepTypeHandler {
  return {
    schema: PortalMessageConfigSchema,
    outputSchema: Type.Object({
      sent: Type.Boolean({
        description: "Whether the message was sent. False when the run was not started from the portal.",
      }),
    }),
    label: "Portal Message",
    description: "Shows a message, with files if needed, to the person who started the workflow from the portal.",
    icon: "ChatTextIcon",

    async execute(stepDef: Record<string, unknown>, ctx: StepExecutionContext) {
      const { slug: _slug, type: _type, outputSchema: _os, ...configFields } = stepDef;
      if (!Value.Check(PortalMessageConfigSchema, configFields)) {
        throw new Error(
          `Invalid ${PORTAL_MESSAGE_STEP} step configuration: ${formatValidationErrors(PortalMessageConfigSchema, configFields)}`,
        );
      }
      const config = configFields as PortalMessageConfig;
      const guarded = guardedField(config);
      if (guarded) throw new Error(`${guarded.field} must not use "${guarded.namespace}": the message leaves Palim`);

      // A gap in a text for an end user is a mistake, not something to only log.
      const resolve = async (text: string, field: string) => {
        const { resolved, warnings } = await ctx.resolveTemplate(text);
        if (warnings.length > 0) throw new Error(`Unresolved template expressions in ${field}: ${warnings.join("; ")}`);
        return resolved;
      };
      const body = config.message ? await resolve(config.message, "message") : "";
      const files: string[] = [];
      for (const [i, file] of (config.files ?? []).entries()) files.push(await resolve(file, `files[${i}]`));

      const sent = ctx.workflowRunId ? await portal.sendMessage(ctx.workflowRunId, { body, files }) : false;
      await ctx.jobLog(
        sent
          ? "Sent the message to the person who submitted the form"
          : "This run was not started from the portal; the message is not sent",
      );
      return { sent };
    },
  };
}

/** The first field that refers to `secret` or `env`, which must not reach the browser. */
function guardedField(config: PortalMessageConfig): { field: "message" | "files"; namespace: string } | null {
  for (const [field, texts] of [
    ["message", [config.message ?? ""]],
    ["files", config.files ?? []],
  ] as const) {
    for (const text of texts) {
      const namespace = guardedReference(text);
      if (namespace) return { field, namespace };
    }
  }
  return null;
}

/**
 * Warns about `portal-message` steps that fail or reach nobody:
 * - neither text nor files
 * - a reference to `secret` or `env`
 * - the workflow has no portal trigger
 *
 * @param definition - The workflow definition to check
 * @returns The warnings, on the message steps
 */
export function getPortalMessageWarnings(definition: DagWorkflowDefinition): TemplateWarning[] {
  const warnings: TemplateWarning[] = [];
  for (const [stepSlug, step] of Object.entries(definition.steps)) {
    if (step.type !== PORTAL_MESSAGE_STEP) continue;
    const { type: _type, outputSchema: _os, ...config } = step as Record<string, unknown>;
    // A malformed configuration has its own warning.
    if (!Value.Check(PortalMessageConfigSchema, config)) continue;
    const { message, files } = config as PortalMessageConfig;
    if (!message?.trim() && !files?.length) {
      warnings.push({ stepSlug, field: "message", message: "The message is empty: give it a text or files." });
    }
    const guarded = guardedField({ message, files });
    if (guarded) {
      warnings.push({
        stepSlug,
        field: guarded.field,
        message: `Must not use "${guarded.namespace}": the message leaves Palim, and the step fails.`,
      });
    }
    if (definition.trigger.type !== "portal") {
      warnings.push({
        stepSlug,
        field: "type",
        message: `Nobody gets this message: the workflow's trigger is "${definition.trigger.type}", not "portal".`,
      });
    }
  }
  return warnings;
}
