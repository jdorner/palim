/**
 * JSON Schema definitions for the built-in workflow control-flow step types
 * (`waitFor`, `emit`, `case`).
 *
 * These schemas mirror the backend TypeBox definitions in
 * `src/extensions/core/workflows/schemas.ts` but are expressed as plain JSON
 * Schema objects so they can be fed directly to `StepConfigForm.svelte`, the
 * same schema-driven renderer used for extension-registered step types.
 *
 * Unlike custom step types, the built-in control-flow types store their config
 * as flat fields directly on the step object (e.g. `step.event`) rather than
 * nested under `step.config`. The sidebar bridges between the two conventions.
 *
 * The `if` step is intentionally NOT covered here: its `condition` is a nested
 * object (a `ref` plus exactly one comparison operator) that the generic form
 * renderer cannot express, so it uses the dedicated `ConditionForm` component.
 *
 * @module
 */

import { EMIT_EVENT_PATTERN, EVENT_NAME_PATTERN } from "$shared/workflows";

/**
 * Config schema for the `waitFor` step: pauses execution until a named signal
 * arrives. The optional `inputSchema` is a JSON Schema object and is therefore
 * left as a complex field (edited via "Edit as JSON").
 */
const WaitForConfigSchema: Record<string, unknown> = {
  type: "object",
  required: ["event"],
  properties: {
    event: {
      type: "string",
      title: "Event",
      description: "Signal event name to wait for. Lowercase letters, digits, dots, dashes, underscores.",
      minLength: 1,
      maxLength: 128,
      pattern: EVENT_NAME_PATTERN,
    },
    timeout: {
      type: "integer",
      title: "Timeout (ms)",
      description:
        "How long to wait before failing, in milliseconds (1 second to 7 days). Leave empty to wait indefinitely.",
      minimum: 1000,
      maximum: 604800000,
    },
    inputSchema: {
      type: "object",
      title: "Input Schema",
      description: "Optional JSON Schema used to validate the incoming signal payload.",
    },
    scope: {
      title: "Scope",
      description:
        "instance: only by direct delivery to this run (signal ID or run + step). broadcast: also resumed by emit steps.",
      anyOf: [{ const: "instance" }, { const: "broadcast" }],
      default: "instance",
    },
    correlate: {
      type: "string",
      title: "Correlation Key",
      description:
        "Optional key resolved when the wait is reached (e.g. '{{trigger.payload.orderId}}'). Only emits with the same key resume it.",
      maxLength: 512,
    },
  },
};

/**
 * Config schema for the `emit` step: sends a named signal to waiting workflows.
 */
const EmitConfigSchema: Record<string, unknown> = {
  type: "object",
  required: ["event"],
  properties: {
    event: {
      type: "string",
      title: "Event",
      description:
        "Signal event name to emit. Supports {{template}} expressions; the resolved name must be lowercase letters, digits, dots, dashes, underscores.",
      minLength: 1,
      pattern: EMIT_EVENT_PATTERN,
    },
    payload: {
      type: "string",
      title: "Payload",
      description: "Optional payload. Supports {{template}} expressions.",
      multiline: true,
    },
    correlate: {
      type: "string",
      title: "Correlation Key",
      description:
        "Optional. Only resume waits with this correlation key (waits without a key are still resumed). Supports {{template}} expressions.",
      maxLength: 512,
    },
    targetRun: {
      type: "string",
      title: "Target Run",
      description: "Optional workflow run ID. Only waits of that run are resumed. Supports {{template}} expressions.",
    },
  },
};

/**
 * Config schema for the `humanTask` step: creates a task in the portal and
 * waits for a person to answer it. `form` is a JSON Schema object, edited by
 * the field builder (`FieldListEditor`) instead of the generic form.
 */
const HumanTaskConfigSchema: Record<string, unknown> = {
  type: "object",
  required: ["title", "assignees"],
  properties: {
    title: {
      type: "string",
      title: "Title",
      description: "Short task title shown in the portal. Supports {{template}} expressions.",
      minLength: 1,
      maxLength: 500,
    },
    body: {
      type: "string",
      title: "Description",
      description: "Markdown text shown with the task. Supports {{template}} expressions.",
      multiline: true,
    },
    assignees: {
      type: "object",
      title: "Assignees",
      description: "Who may answer: usernames and/or role names. Supports {{template}} expressions.",
      properties: {
        users: { type: "array", title: "Users", items: { type: "string" } },
        roles: { type: "array", title: "Roles", items: { type: "string" } },
      },
    },
    outcomes: {
      type: "array",
      title: "Outcomes",
      description: "Answer buttons. The chosen id becomes the step result's outcome. Default: approve / reject.",
      items: {
        type: "object",
        properties: {
          id: { type: "string", title: "Id", pattern: "^[a-z][a-z0-9_-]*$" },
          label: { type: "string", title: "Label" },
          style: {
            title: "Style",
            anyOf: [{ const: "default" }, { const: "primary" }, { const: "danger" }],
            default: "default",
          },
          requiresForm: {
            type: "boolean",
            title: "Form must be complete",
            description: "Set to false for answers that do not need the form, e.g. Reject. Default: true.",
          },
          requiresComment: {
            type: "boolean",
            title: "Requires a comment",
            description: "Whether this answer needs a comment.",
          },
        },
      },
    },
    context: {
      type: "object",
      title: "Context",
      description: "Additional key/value details shown with the task. Supports {{template}} expressions.",
      additionalProperties: { type: "string" },
    },
    form: {
      type: "object",
      title: "Form",
      description: "Optional form the person fills in; the data becomes the step result's data.",
    },
    requireComment: {
      type: "boolean",
      title: "Require comment",
      description: "Whether the person must leave a comment with the answer.",
    },
    priority: {
      title: "Priority",
      anyOf: [{ const: "normal" }, { const: "high" }, { const: "low" }],
      default: "normal",
    },
    notify: {
      type: "boolean",
      title: "Notify assignees",
      description:
        "Tells everyone the task is assigned to, through the channel of their account (e.g. e-mail): when it is created, reassigned to them, or due.",
      default: true,
    },
    dueIn: {
      type: "integer",
      title: "Due in (ms)",
      description:
        "When the task is due, in milliseconds after it was created (1 second to 365 days). The assignees get a reminder then; the run keeps waiting. Must be shorter than the timeout.",
      minimum: 1000,
      maximum: 31536000000,
    },
    timeout: {
      type: "integer",
      title: "Timeout (ms)",
      description:
        "How long the task stays open, in milliseconds (1 second to 7 days). Leave empty to wait indefinitely.",
      minimum: 1000,
      maximum: 604800000,
    },
    onTimeout: {
      title: "On timeout",
      description: 'fail: the run fails. expire: the run continues with outcome "expired".',
      anyOf: [{ const: "fail" }, { const: "expire" }],
      default: "fail",
    },
  },
};

/**
 * Config schema for the `case` step: multi-way branch on a match expression.
 *
 * `paths` lists the branch key names; the actual branch targets are wired
 * through graph edges (`branch: "<key>"`), not stored on the step.
 */
const CaseConfigSchema: Record<string, unknown> = {
  type: "object",
  required: ["match"],
  properties: {
    match: {
      type: "string",
      title: "Match",
      description: "Expression to evaluate. Supports {{template}} expressions. Its resolved value selects a branch.",
      minLength: 1,
    },
    paths: {
      type: "array",
      title: "Paths",
      description: "Branch key names. Connect each key to a target step via graph edges.",
      items: { type: "string" },
    },
    default: {
      type: "string",
      title: "Default",
      description: "Optional branch key to use when no path matches.",
    },
  },
};

/**
 * Config schema for the `iterator` step: splits an array into per-item execution.
 */
const IteratorConfigSchema: Record<string, unknown> = {
  type: "object",
  required: ["items"],
  properties: {
    items: {
      type: "string",
      title: "Items",
      description: "Template expression resolving to a JSON array (e.g. '{{trigger.payload}}').",
      minLength: 1,
    },
    as: {
      type: "string",
      title: "Item Variable",
      description: "Variable name for the current element in body step templates. Default: 'item'.",
      pattern: "^[a-zA-Z][a-zA-Z0-9_]*$",
    },
  },
};

/**
 * Config schema for the `aggregator` step: collects per-iteration results.
 */
const AggregatorConfigSchema: Record<string, unknown> = {
  type: "object",
  required: ["iterator"],
  properties: {
    iterator: {
      type: "string",
      title: "Iterator",
      description: "Slug of the paired iterator node.",
      minLength: 1,
    },
  },
};

/**
 * Registry mapping a built-in control-flow step type to its config schema.
 * Types absent from this map (currently only `if`) use a bespoke form instead.
 */
const BUILTIN_STEP_CONFIG_SCHEMAS: Record<string, Record<string, unknown>> = {
  waitFor: WaitForConfigSchema,
  humanTask: HumanTaskConfigSchema,
  emit: EmitConfigSchema,
  case: CaseConfigSchema,
  iterator: IteratorConfigSchema,
  aggregator: AggregatorConfigSchema,
};

/**
 * Returns the config schema for a built-in control-flow step type, or
 * `undefined` if the type has no schema-driven form.
 *
 * @param type - The step type identifier (e.g. "waitFor")
 * @returns The JSON Schema for the type, or undefined
 */
export function builtinConfigSchema(type: string): Record<string, unknown> | undefined {
  return BUILTIN_STEP_CONFIG_SCHEMAS[type];
}

/** Fields of built-in step types that have a dedicated editor instead of the generic form. */
const DEDICATED_FIELDS: Record<string, readonly string[]> = {
  humanTask: ["form"],
};

/**
 * Returns the fields of a built-in step type that are edited by a dedicated
 * editor (e.g. the humanTask form builder) rather than the generic form.
 *
 * @param type - The step type identifier
 * @returns The field names (empty when none)
 */
function dedicatedFields(type: string): readonly string[] {
  return DEDICATED_FIELDS[type] ?? [];
}

/**
 * Returns the config schema for the generic form of a built-in step type:
 * {@link builtinConfigSchema} without the fields that have a dedicated editor.
 *
 * @param type - The step type identifier
 * @returns The JSON Schema for the generic form, or undefined
 */
export function genericFormSchema(type: string): Record<string, unknown> | undefined {
  const schema = builtinConfigSchema(type);
  const omit = dedicatedFields(type);
  if (!schema || omit.length === 0) return schema;
  const properties = { ...(schema.properties as Record<string, unknown>) };
  for (const field of omit) delete properties[field];
  return { ...schema, properties };
}
