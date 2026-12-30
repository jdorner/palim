/**
 * Static analysis of workflow definitions: output schema resolution and the
 * advisory warnings shown in the editor (missing dependencies, invalid step
 * config, trigger refs, templates).
 *
 * @module
 */

import type { ExtensionContext, OutputSchemaContext, StepConfigIssue } from "@ext/types";
import { resolvedSelfFields } from "@shared/extensions";
import { formDataSchema, normalizeForm } from "@shared/forms";
import { isBuiltinStepType, type OutputSchema, type OutputSchemas, walkSchemaPath } from "@shared/workflows";
import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { resolveHandlerOutputSchema } from "@src/extensions/engine/stepTypeSerialization";
import { SANDBOX_TOOL_NAMES } from "@src/tools/file";
import type { TemplateVariableResolver } from "@src/variables";
import { getAssigneeWarnings } from "./assigneeCheck";
import { getStartTargetWarnings } from "./autoStart";
import { getUndeclaredConfigKeyWarnings } from "./configKeys";
import { getConnectionWarnings } from "./connectionReferenceCheck";
import { type TemplateWarning, validateDagWorkflowTemplates } from "./dagTemplateValidation";
import { validateIteratorPairing } from "./dagValidation";
import { definitionTopology } from "./definitionTopology";
import { getDesignWarnings } from "./designWarnings";
import { humanTaskOutputSchema } from "./humanTask";
import { getOutcomeCoverageWarnings } from "./outcomeCoverage";
import { compileOutputSchema, resolveTriggerOutputSchemaJson } from "./outputSchemaCompiler";
import { getPortalMessageWarnings } from "./portalMessage";
import { getPortalRunAs } from "./portalRunAs";
import type { DagAggregatorStep, DagHumanTaskStep, DagWorkflowDefinition, OutputSchemaShorthand } from "./schemas";
import { getSkillCommandWarnings, type SkillPrograms } from "./skillCommandCheck";
import type { StartSelection } from "./startSelection";
import type { TemplateSecretResolver } from "./template";
import { getTriggerRefWarnings, type TriggerRefLookup } from "./triggerRefs";
import { getWebhookResponseWarnings } from "./webhookResponse";
import { getFormWarnings } from "./workflowForms";

/**
 * The resolved `outputSchemas` payload together with any warnings accumulated
 * while building it (unrecognized type hints, per-step failures).
 */
interface BuildOutputSchemasResult {
  /** Canonical JSON Schema payload for the workflow trigger and steps. */
  outputSchemas: OutputSchemas;
  /** Non-fatal warnings produced during compilation/resolution. */
  warnings: TemplateWarning[];
}

/**
 * Serializes a live TypeBox schema into a plain JSON Schema record.
 *
 * The handler-declared `outputSchema` is a TypeBox `TSchema`; the wire payload
 * requires a plain JSON Schema object. A structural clone via JSON round-trip
 * mirrors the registry's own serialization, so completion and validation see
 * the identical shape the registry ships as `StepTypeInfo.outputSchema`.
 *
 * @param schema - The live TypeBox schema declared by a step-type handler
 * @returns A plain JSON Schema record
 */
function serializeHandlerSchema(schema: TSchema): OutputSchema {
  return JSON.parse(JSON.stringify(schema)) as OutputSchema;
}

/**
 * The built-in output schema of an `aggregator` step, mirroring the result
 * written by the coordinator: `totalItems`/`succeeded`/`failed` counts and
 * `results`, one object per iteration keyed by the body steps that ran in it
 * (each typed with that step's own schema when it has one; none is required,
 * because a step on a branch not taken is absent from that pass).
 *
 * @param definition - The workflow definition
 * @param step - The aggregator step definition
 * @param resolveStepSchema - Resolves another step's output schema (`null` when unknown)
 * @returns The JSON Schema of the step result
 */
function aggregatorOutputSchema(
  definition: DagWorkflowDefinition,
  step: DagAggregatorStep,
  resolveStepSchema: (slug: string) => OutputSchema | null,
): OutputSchema {
  const iterationProperties: Record<string, unknown> = {};
  if (definition.steps[step.iterator]?.type === "iterator") {
    for (const slug of definitionTopology(definition).iteratorBody(step.iterator)?.steps ?? []) {
      iterationProperties[slug] = resolveStepSchema(slug) ?? {};
    }
  }
  return {
    type: "object",
    properties: {
      results: { type: "array", items: { type: "object", properties: iterationProperties } },
      totalItems: { type: "number" },
      succeeded: { type: "number" },
      failed: { type: "number" },
    },
  } as OutputSchema;
}

/**
 * Builds the canonical `outputSchemas` payload (JSON Schema everywhere) for a
 * DAG workflow, applying the source-precedence rules and isolating per-step
 * failures so a single bad step never aborts the whole build.
 *
 * Per-step precedence (highest wins):
 * 1. A hand-authored Type_Hint_Shorthand `outputSchema` on the step, compiled to
 *    JSON Schema via {@link compileOutputSchema}.
 * 2. The step-type handler's declared `outputSchema` (a live TypeBox schema),
 *    serialized to JSON Schema.
 * 3. Neither: the slug is left absent from `outputSchemas.steps`.
 *
 * Step schemas are resolved lazily and memoized, so a config-derived handler
 * schema can look up other steps' (or the trigger's) schemas through the
 * {@link OutputSchemaContext} it receives. A reference that leads back to a step
 * currently being resolved (a self-reference or a cycle) resolves to `undefined`.
 *
 * The trigger schema is resolved via {@link resolveTriggerOutputSchemaJson},
 * preferring an explicit shorthand over the built-in default and compiling the
 * chosen shorthand to JSON Schema.
 *
 * `outputSchemas.builtin` additionally carries the trigger's and each step's
 * schema as its type provides it, ignoring hand-authored shorthands, so the
 * editor can show what a hand-authored schema overrides.
 *
 * This function is pure and NEVER throws: each step is wrapped in a try/catch so
 * a failure skips that slug and processing continues, and all warnings are
 * accumulated into the returned array rather than surfaced as exceptions.
 *
 * @param definition - The DAG workflow definition whose schemas are being built
 * @param getHandlerOutputSchema - Resolver returning the handler-declared TypeBox
 *   schema already resolved for THIS step instance, or `undefined` when no handler
 *   (or no schema) exists. Receives the step type, the full step definition, and
 *   the workflow-scoped {@link OutputSchemaContext} so the caller can resolve a
 *   config-derived (function-form) `outputSchema` against the instance's config.
 *   Because the resolution happens in the injected resolver,
 *   {@link buildOutputSchemas} stays agnostic of the static-vs-function distinction.
 * @param getTriggerTypeSchema - Returns the payload schema an extension registered
 *   for a trigger type (`ctx.triggerTypes.get(type)?.outputSchema`); omit when
 *   extension trigger types are not resolved.
 * @returns The resolved `outputSchemas` payload and any accumulated warnings
 */
export function buildOutputSchemas(
  definition: DagWorkflowDefinition,
  getHandlerOutputSchema: (
    type: string,
    stepDef: Record<string, unknown>,
    schemaCtx: OutputSchemaContext,
  ) => TSchema | undefined,
  getTriggerTypeSchema?: (type: string) => TSchema | undefined,
): BuildOutputSchemasResult {
  const warnings: TemplateWarning[] = [];

  // The trigger type's own schema (built-in default or extension-registered);
  // a portal trigger's form fields describe `trigger.payload.data`.
  let builtinTrigger: OutputSchema | null = null;
  try {
    const registered = getTriggerTypeSchema?.(definition.trigger.type);
    builtinTrigger = resolveTriggerOutputSchemaJson(
      definition.trigger.type,
      undefined,
      undefined,
      registered ? serializeHandlerSchema(registered) : undefined,
    );
    const { trigger: triggerDef } = definition;
    const portal = triggerDef.type === "portal" ? (triggerDef.portal ?? {}) : null;
    if (
      builtinTrigger &&
      portal &&
      typeof builtinTrigger.properties === "object" &&
      builtinTrigger.properties !== null
    ) {
      const form = normalizeForm(portal.form);
      if (form) {
        builtinTrigger = {
          ...builtinTrigger,
          properties: { ...builtinTrigger.properties, data: formDataSchema(form) },
        };
      }
    }
  } catch {
    // Trigger resolution is best-effort: fall back to null on any failure.
    builtinTrigger = null;
  }

  // A hand-authored shorthand replaces the whole payload schema.
  let trigger: OutputSchema | null = builtinTrigger;
  const explicitTrigger = definition.trigger.outputSchema as OutputSchemaShorthand | undefined;
  if (explicitTrigger) {
    trigger = compileOutputSchema(explicitTrigger, (message) => {
      warnings.push({ stepSlug: "trigger", field: "outputSchema", message });
    });
  }

  // Memoized per-step resolution. `null` marks a slug resolved to "no schema".
  const resolvedSteps = new Map<string, OutputSchema | null>();
  const visiting = new Set<string>();

  const schemaCtx: OutputSchemaContext = {
    resolveReferenceSchema(expr: string): TSchema | undefined {
      const parts = expr.trim().split(".");
      let root: OutputSchema | null = null;
      let path: string[];
      if (parts[0] === "trigger" && parts[1] === "payload") {
        root = trigger;
        path = parts.slice(2);
      } else if (parts[0] === "steps" && parts.length >= 3 && parts[2] === "result") {
        root = resolveStep(parts[1]!);
        path = parts.slice(3);
      } else {
        return undefined;
      }
      const walked = walkSchemaPath(root, path);
      return walked.resolved && walked.node ? (walked.node as TSchema) : undefined;
    },
  };

  function resolveStep(slug: string): OutputSchema | null {
    if (resolvedSteps.has(slug)) return resolvedSteps.get(slug)!;
    const stepDef = definition.steps[slug];
    // Unknown slug, self-reference, or cycle: no schema (not memoized for the
    // in-progress slug so its own resolution still completes normally).
    if (!stepDef || visiting.has(slug)) return null;

    visiting.add(slug);
    let schema: OutputSchema | null = null;
    try {
      const handAuthored = (stepDef as { outputSchema?: OutputSchemaShorthand }).outputSchema;
      // Precedence 1: hand-authored shorthand wins, compiled to JSON Schema.
      schema = handAuthored
        ? compileOutputSchema(handAuthored, (message) => {
            warnings.push({ stepSlug: slug, field: "outputSchema", message });
          })
        : builtinStepSchema(stepDef as Record<string, unknown> & { type: string });
    } catch {
      // Per-step resilience: skip this slug and continue with the rest.
      schema = null;
    } finally {
      visiting.delete(slug);
    }
    resolvedSteps.set(slug, schema);
    return schema;
  }

  /**
   * The schema a step's type provides, ignoring a hand-authored `outputSchema`.
   *
   * @param stepDef - The step definition
   * @returns The JSON Schema, or null when the type provides none
   */
  function builtinStepSchema(stepDef: Record<string, unknown> & { type: string }): OutputSchema | null {
    if (stepDef.type === "humanTask") {
      // Built-in node with a config-derived result shape (outcomes, form).
      return humanTaskOutputSchema(stepDef as unknown as DagHumanTaskStep);
    }
    if (stepDef.type === "aggregator") {
      // Built-in node: counts plus one entry per iteration, keyed by the
      // body's terminal steps.
      return aggregatorOutputSchema(definition, stepDef as unknown as DagAggregatorStep, resolveStep);
    }
    // Precedence 2: handler-declared TypeBox schema (static or config-derived),
    // resolved for this instance and serialized to JSON Schema.
    // Precedence 3: neither -> slug absent, no action.
    const handlerSchema = getHandlerOutputSchema(stepDef.type, stepDef, schemaCtx);
    return handlerSchema ? serializeHandlerSchema(handlerSchema) : null;
  }

  const steps: Record<string, OutputSchema> = {};
  for (const slug of Object.keys(definition.steps)) {
    const schema = resolveStep(slug);
    if (schema) steps[slug] = schema;
  }

  const builtinSteps: Record<string, OutputSchema> = {};
  for (const [slug, stepDef] of Object.entries(definition.steps)) {
    let schema: OutputSchema | null;
    if ((stepDef as { outputSchema?: unknown }).outputSchema) {
      try {
        schema = builtinStepSchema(stepDef as Record<string, unknown> & { type: string });
      } catch {
        schema = null;
      }
    } else {
      schema = steps[slug] ?? null;
    }
    if (schema) builtinSteps[slug] = schema;
  }

  return { outputSchemas: { trigger, steps, builtin: { trigger: builtinTrigger, steps: builtinSteps } }, warnings };
}

/**
 * Produces per-step warnings for dependencies that are not currently available.
 *
 * @param definition - The DAG workflow definition to check
 * @param ctx - Extension context for querying available tools, skills, and step handlers
 * @returns Array of per-step warnings (empty if all dependencies are satisfied)
 */
export function getDependencyWarnings(definition: DagWorkflowDefinition, ctx: ExtensionContext): TemplateWarning[] {
  const availableTools = new Set([...ctx.tools.names(), ...SANDBOX_TOOL_NAMES]);
  const availableSkills = new Set(ctx.skills.names());
  const warnings: TemplateWarning[] = [];

  for (const [slug, stepDef] of Object.entries(definition.steps)) {
    // Human task nodes need the HITL service (their shape is checked by the definition schema).
    if (stepDef.type === "humanTask") {
      if (!ctx.internal?.hitl) {
        warnings.push({
          stepSlug: slug,
          field: "type",
          message: "Human tasks are disabled (set HITL_ENABLED=true)",
        });
      }
      continue;
    }

    // Check custom (extension-registered) step types are available
    if (!isBuiltinStepType(stepDef.type)) {
      const handler = ctx.stepTypes.get(stepDef.type);
      if (!handler) {
        warnings.push({
          stepSlug: slug,
          field: "type",
          message: `Step type "${stepDef.type}" is not available (extension disabled or not installed)`,
        });
        continue;
      }
      // The step type exists: validate its config against the handler's own
      // TypeBox schema. Otherwise a malformed custom step (e.g. a field with
      // the wrong type) passes the generic DagStep schema at write time and
      // only fails when the step actually runs. Mirror the handler's own
      // validation contract: strip the keys the handler ignores (`type`,
      // `slug`, `outputSchema`) and check the remaining config fields.
      const { type: _type, slug: _slug, outputSchema: _os, ...configFields } = stepDef as Record<string, unknown>;
      if (!Value.Check(handler.schema, configFields)) {
        for (const err of Value.Errors(handler.schema, configFields)) {
          const field = err.path ? err.path.replace(/^\//, "").replace(/\//g, ".") : stepDef.type;
          warnings.push({
            stepSlug: slug,
            field: field || "config",
            message: `Invalid "${stepDef.type}" step config: ${err.message}${err.path ? ` (at ${err.path})` : ""}`,
          });
        }
        continue;
      }
      // Rules the schema cannot express (e.g. conflicting fields), checked by
      // the handler itself. A throwing check is a handler bug, not a config
      // problem, so it is ignored rather than blocking the workflow.
      let issues: StepConfigIssue[] = [];
      try {
        issues = handler.validateConfig?.(configFields) ?? [];
      } catch {
        issues = [];
      }
      for (const issue of issues) {
        warnings.push({
          stepSlug: slug,
          field: issue.field || "config",
          message: `Invalid "${stepDef.type}" step config: ${issue.message}`,
        });
      }
      continue;
    }

    if (stepDef.type !== "agent") continue;
    const agentStep = stepDef as { tools?: string[]; skills?: string[] };

    if (agentStep.tools) {
      for (const tool of agentStep.tools) {
        if (!availableTools.has(tool)) {
          warnings.push({
            stepSlug: slug,
            field: "tools",
            message: `Tool "${tool}" is not available (not registered or extension disabled)`,
          });
        }
      }
    }
    if (agentStep.skills) {
      for (const skill of agentStep.skills) {
        if (!availableSkills.has(skill)) {
          warnings.push({
            stepSlug: slug,
            field: "skills",
            message: `Skill "${skill}" is not available (not found or extension disabled)`,
          });
        }
      }
    }
  }

  return warnings;
}

/** Output schemas and advisory warnings of a workflow definition. */
export interface WorkflowAnalysis {
  outputSchemas: OutputSchemas;
  warnings: TemplateWarning[];
}

/**
 * Creates the analyzer shared by the list, detail, and draft-analysis routes,
 * so the three cannot diverge. It resolves a workflow's output schemas and
 * collects every advisory warning (trigger refs, templates, step dependencies,
 * skill commands, assignees, undeclared config keys, iterator pairing, human task outcome coverage, forms,
 * webhook responses, design, schema compiler).
 *
 * @param ctx - Extension context (step types, secrets, variables)
 * @param selection - Which other workflows may start; enables the warnings that depend on them
 * @returns The analyze function
 */
export function createWorkflowAnalyzer(
  ctx: ExtensionContext,
  selection?: Pick<StartSelection, "autoStartable" | "blockerOf">,
): (def: DagWorkflowDefinition, triggerRefs: TriggerRefLookup) => Promise<WorkflowAnalysis> {
  // Read per analysis: skills come and go with their extensions.
  const skillPrograms = (): SkillPrograms[] =>
    ctx.skills.names().map((name) => ({ name, programNames: ctx.skills.resolve(name)?.programNames ?? [] }));

  // Adapter: wrap ctx.internal.secrets into a TemplateSecretResolver for validation
  const secretResolver: TemplateSecretResolver | undefined = ctx.internal?.secrets
    ? {
        async resolve(name: string, consumer: string) {
          const value = await ctx.internal!.secrets.resolveAs(name, consumer);
          return { value, granted: value !== null, reason: value === null ? "denied or not found" : undefined };
        },
      }
    : undefined;

  // Adapter: wrap ctx.internal.variables into a TemplateVariableResolver for
  // load-time validation (existence checks). Undefined when the variable
  // store is not exposed, in which case var-existence checks are skipped.
  const variableResolver: TemplateVariableResolver | undefined = ctx.internal?.variables
    ? {
        resolve: (key: string) => ctx.internal!.variables.resolve(key),
        has: (key: string) => ctx.internal!.variables.has(key),
      }
    : undefined;

  const hitl = ctx.internal?.hitl;

  // Run-as accounts of portal triggers are only checkable while the portal exists.
  const portal = ctx.internal?.portal;
  const describeRunAs = portal
    ? (workflowName: string) => {
        const userId = getPortalRunAs(workflowName);
        return userId ? portal.describeRunAs(userId) : null;
      }
    : undefined;

  return async function analyzeWorkflow(def, triggerRefs) {
    // Schemas are resolved BEFORE template validation so the validator and
    // the editor share one resolution.
    const getTriggerType = (type: string) => ctx.triggerTypes.get(type);
    const { outputSchemas, warnings: schemaWarnings } = buildOutputSchemas(
      def,
      (type, stepDef, schemaCtx) =>
        resolveHandlerOutputSchema(ctx.stepTypes.get(type)?.outputSchema, stepDef, schemaCtx),
      (type) => getTriggerType(type)?.outputSchema,
    );
    const templateWarnings = await validateDagWorkflowTemplates(def, {
      workflowName: def.name,
      secretStore: secretResolver,
      variableStore: variableResolver,
      resolveStepOutputSchema: (slug) => outputSchemas.steps[slug] ?? null,
      resolveTriggerOutputSchema: () => outputSchemas.trigger,
      allowsSelfReference: (type) => ctx.stepTypes.get(type)?.selfReference === true,
      resolvedSelfFields: (step, field) => {
        const order = ctx.stepTypes.get(step.type)?.selfReferenceOrder;
        return order ? resolvedSelfFields(order, step as Record<string, unknown>, field) : [];
      },
    });
    const pairingWarnings: TemplateWarning[] = validateIteratorPairing(def).map((e) => ({
      stepSlug: "",
      field: "pairing",
      message: e.message,
    }));
    return {
      outputSchemas,
      warnings: [
        ...getTriggerRefWarnings(def, triggerRefs, describeRunAs, getTriggerType),
        ...templateWarnings,
        ...getDependencyWarnings(def, ctx),
        ...getSkillCommandWarnings(def, skillPrograms()),
        ...getConnectionWarnings(
          def,
          (type) => ctx.stepTypes.get(type)?.schema,
          (name) => ctx.connections.get(name),
        ),
        ...(hitl ? getAssigneeWarnings(def, () => hitl.listPeople()) : []),
        ...getUndeclaredConfigKeyWarnings(def, (type) => ctx.stepTypes.get(type)?.schema),
        ...(selection ? getStartTargetWarnings(def, selection.blockerOf) : []),
        ...getWebhookResponseWarnings(def, selection?.autoStartable() ?? []),
        ...getPortalMessageWarnings(def),
        ...pairingWarnings,
        ...getOutcomeCoverageWarnings(def),
        ...getFormWarnings(def),
        ...getDesignWarnings(def, (slug) => outputSchemas.steps[slug] ?? null),
        ...schemaWarnings,
      ],
    };
  };
}
