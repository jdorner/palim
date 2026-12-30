/**
 * Workflow pipeline types shared between backend and frontend.
 *
 * @module
 */

/**
 * Canonical machine-readable output schema for a workflow step or trigger.
 *
 * This is the single source of truth for the canonical output schema shape: a
 * JSON Schema object (represented as an untyped record of JSON Schema keywords
 * such as `type`, `properties`, `enum`, `description`). It is distinct from the
 * backend type-hint shorthand used in `*.json5` workflow files, which is
 * compiled into this canonical form.
 */
export type OutputSchema = Record<string, unknown>;

/**
 * A single value in the output-schema shorthand: a leaf type hint
 * (`"string"`, `"number"`, `"boolean"`, `"object"` for an open object, `"any"`
 * for an unconstrained value), a nested map, or a one-element array whose
 * element describes the array items (`["string"]`, `[{ id: "string" }]`).
 */
export type OutputSchemaShorthandValue = string | OutputSchemaShorthand | [OutputSchemaShorthandValue];

/**
 * The type-hint shorthand used to author a node's output shape in JSON5
 * workflow definitions. Keys are property names, values are
 * {@link OutputSchemaShorthandValue}s. Compiled to the canonical
 * {@link OutputSchema} by the backend.
 */
export type OutputSchemaShorthand = { [key: string]: OutputSchemaShorthandValue };

/**
 * The trigger types built into the workflow engine. Extensions add further
 * types (`ctx.triggerTypes.register`), which may not reuse these names.
 */
export const BUILTIN_TRIGGER_TYPES = ["manual", "webhook", "schedule", "filewatcher", "portal"] as const;

/** A built-in trigger type. */
export type BuiltinTriggerType = (typeof BUILTIN_TRIGGER_TYPES)[number];

/** Built-in trigger types whose `trigger.ref` names a webhook, schedule, or file watcher. */
export const BUILTIN_REF_TRIGGER_TYPES = ["webhook", "schedule", "filewatcher"] as const;

/**
 * Whether a trigger type is built into the engine (as opposed to registered by an extension).
 *
 * @param type - The trigger type
 * @returns True for the built-in types
 */
export function isBuiltinTriggerType(type: string): type is BuiltinTriggerType {
  return (BUILTIN_TRIGGER_TYPES as readonly string[]).includes(type);
}

/**
 * How a trigger type takes a `ref`: `required` (built-in webhook, schedule,
 * and file watcher triggers, and extension types with refs), `none` (manual,
 * portal, and extension types without refs), or `unknown` (a type no active
 * extension registers, so the rule cannot be checked). The one place this
 * rule lives; backend save checks and frontend validation both call it.
 *
 * @param type - The trigger type
 * @param lookup - Looks up an extension trigger type; undefined when none is registered
 * @returns The ref rule of the type
 */
export function triggerRefMode(
  type: string,
  lookup: (type: string) => { hasRefs: boolean } | undefined,
): "required" | "none" | "unknown" {
  if (isBuiltinTriggerType(type)) {
    return (BUILTIN_REF_TRIGGER_TYPES as readonly string[]).includes(type) ? "required" : "none";
  }
  const registered = lookup(type);
  if (!registered) return "unknown";
  return registered.hasRefs ? "required" : "none";
}

/** Pattern a trigger type name must match: lowercase letters, digits, and dashes, starting with a letter. */
export const TRIGGER_TYPE_PATTERN = "^[a-z][a-z0-9-]{0,63}$";

/**
 * The step types the workflow engine defines itself, each with its own schema
 * and flat fields on the step. Every other step type is registered by an
 * extension and keeps its settings under `config`. This is the only list of
 * them: the backend schema, `registerStepType`, the builder and the editor
 * all derive from it.
 */
export const BUILTIN_STEP_TYPES = [
  "agent",
  "if",
  "case",
  "iterator",
  "aggregator",
  "waitFor",
  "humanTask",
  "emit",
] as const;

/** A built-in step type. */
export type BuiltinStepType = (typeof BUILTIN_STEP_TYPES)[number];

/**
 * Checks whether a step type is one of {@link BUILTIN_STEP_TYPES}.
 *
 * @param type - Step type name
 * @returns True for a built-in step type
 */
export function isBuiltinStepType(type: string): type is BuiltinStepType {
  return (BUILTIN_STEP_TYPES as readonly string[]).includes(type);
}

/** Maximum length of a slug: a workflow name or a step key. */
export const SLUG_MAX_LENGTH = 64;

/**
 * Unanchored, unbounded slug pattern (lowercase letters, digits, and dashes,
 * starting with a letter), for embedding in larger patterns that find slugs.
 */
export const SLUG_SOURCE = "[a-z][a-z0-9-]*";

/** Pattern a workflow name or step key must match, including {@link SLUG_MAX_LENGTH}. */
export const SLUG_PATTERN = `^[a-z][a-z0-9-]{0,${SLUG_MAX_LENGTH - 1}}$`;

/** Maximum length of a workflow's `description`. */
export const WORKFLOW_DESCRIPTION_MAX_LENGTH = 256;

/** Maximum length of a workflow's `group` name. */
export const WORKFLOW_GROUP_MAX_LENGTH = 64;

/**
 * Configuration of a `portal` trigger (`trigger.portal`): how the workflow is
 * offered in the portal and who may start it. Mirrors the backend schema
 * `PortalTriggerConfigSchema`.
 */
export interface PortalTriggerConfig {
  /** Title shown in the portal (defaults to the workflow name). */
  title?: string;
  /** Explanation shown above the form (defaults to the workflow description). */
  description?: string;
  /** Role names that may start the workflow; empty = everyone with `portal:start`. */
  roles?: string[];
  /** The form to fill in: a `FormSpec`. Its data arrives as `trigger.payload.data`. */
  form?: Record<string, unknown>;
}

/**
 * The `outputSchemas` payload returned by the workflow detail API.
 *
 * Carries the resolved canonical JSON Schemas for the workflow trigger and for
 * every step, keyed by step slug.
 */
export interface OutputSchemas {
  /** Resolved trigger output schema as JSON Schema, or null when unavailable. */
  trigger: OutputSchema | null;
  /** Per-step output schemas keyed by step slug, as JSON Schema. */
  steps: Record<string, OutputSchema>;
  /**
   * The schemas the trigger type and step types provide, ignoring any
   * hand-authored `outputSchema`, so the editor can show what an empty
   * schema means and what a hand-authored one overrides. Absent on payloads
   * built before this field existed.
   */
  builtin?: {
    /** The trigger type's schema, or null when the type has none. */
    trigger: OutputSchema | null;
    /** Per-step built-in schemas keyed by step slug; slugs without one are absent. */
    steps: Record<string, OutputSchema>;
  };
}

/**
 * Canonical default env-var allowlist for workflow templates.
 *
 * These are the environment variable NAMES that workflow templates may reference
 * by default (via `{{env.NAME}}`), before any per-instance additions are unioned
 * in. This is the single source of truth shared by the backend template engine,
 * the backend DAG validator, and the frontend template scope.
 */
export const DEFAULT_ENV_ALLOWLIST: readonly string[] = [
  "WEB_SCHEME",
  "WEB_HOST",
  "WEB_PORT",
  "AGENT_WORK_DIR",
  "NODE_ENV",
];

/**
 * Fields of the `run` template namespace (`{{run.id}}`, ...), describing the
 * workflow run a template is resolved in. Single source of truth for the
 * backend template engine, the DAG validator, and the frontend autocomplete.
 */
export const RUN_TEMPLATE_FIELDS = ["id", "workflow", "createdBy", "baseUrl", "url"] as const;

/** A field of the `run` template namespace. */
export type RunTemplateField = (typeof RUN_TEMPLATE_FIELDS)[number];

/** Values of the `run` template namespace. */
export interface RunTemplateInfo {
  /** The workflow run ID. */
  id: string;
  /** The workflow name. */
  workflow: string;
  /** User ID of the run's creator, or null for system-started runs. */
  createdBy: string | null;
  /** Base URL of the operator UI (`WEB_PUBLIC_URL`, else the server origin), no trailing slash. */
  baseUrl: string;
  /** Link to this run's page in the operator UI. */
  url: string;
}

/**
 * The node a dot-path resolves to within an {@link OutputSchema}, plus what is
 * reachable from it.
 *
 * Returned by {@link walkSchemaPath}. Used by the frontend autocomplete engine
 * (to derive suggestions from `children` and metadata from `node`) and by the
 * backend template validator (to decide path existence from `resolved`), so both
 * callers share a single resolution.
 */
export interface ResolvedExpression {
  /** Whether the path resolves to a node in the schema. */
  resolved: boolean;
  /** The resolved JSON Schema node, when resolved. */
  node?: OutputSchema;
  /** Immediate child property names, when the resolved node is an object. */
  children: string[];
}

/**
 * Resolves a dot-path against a canonical {@link OutputSchema}.
 *
 * Descends object nodes segment by segment via their `properties` map. A node is
 * treated as an object when its `type` is `"object"` or when it exposes a
 * `properties` map. Leaf/primitive nodes, unconstrained `{}` nodes, and malformed
 * nodes have no known children.
 *
 * Behavior:
 * - A `null` schema yields `{ resolved: false, children: [] }`.
 * - A segment that is not present under the current node's `properties` yields
 *   `resolved: false` with no children, unless the object node is open:
 *   `additionalProperties: true` resolves the rest of the path to an
 *   unconstrained `{}` node, and an `additionalProperties` schema is walked with
 *   the remaining segments.
 * - On an array node, `length` resolves to an integer and a numeric segment
 *   (`rows.0.name`) descends into the element schema.
 * - When the whole path lands on a node (object or leaf), it resolves
 *   (`resolved: true`). For object nodes, `children` lists the immediate
 *   `properties` keys; for leaf nodes, `children` is empty.
 *
 * This function is pure and dependency-free so both the frontend autocomplete
 * engine and the backend template validator can import the single implementation.
 *
 * @param schema - The canonical JSON Schema to walk, or `null` when unavailable.
 * @param path - The dot-path segments to descend, in order.
 * @returns The resolution result: whether the path resolved, the resolved node,
 *   and the immediate child property names.
 */
export function walkSchemaPath(schema: OutputSchema | null, path: string[]): ResolvedExpression {
  if (schema === null || typeof schema !== "object") {
    return { resolved: false, children: [] };
  }

  let node: OutputSchema = unwrapNullable(schema);

  for (const [i, segment] of path.entries()) {
    // Arrays: `length` and numeric indices (`rows.0.name`) are valid at runtime.
    if (node.type === "array" || unwrapArrayItems(node) !== null) {
      const element = unwrapArrayItems(node);
      if (segment === "length") {
        node = { type: "integer" };
        continue;
      }
      if (element !== null && /^\d+$/.test(segment)) {
        node = unwrapNullable(element);
        continue;
      }
      return { resolved: false, children: [] };
    }
    const next = getProperties(node)?.[segment];
    if (next !== undefined && next !== null && typeof next === "object") {
      node = unwrapNullable(next as OutputSchema);
      continue;
    }
    if (!isObjectSchemaNode(node)) {
      return { resolved: false, children: [] };
    }
    // Open object: unknown keys are allowed. `additionalProperties: true`
    // admits anything below, so the rest of the path cannot be checked.
    const additional = node.additionalProperties;
    if (additional === true) {
      return { resolved: true, node: {}, children: [] };
    }
    if (additional !== null && typeof additional === "object") {
      return walkSchemaPath(additional as OutputSchema, path.slice(i + 1));
    }
    return { resolved: false, children: [] };
  }

  return { resolved: true, node, children: listChildren(node) };
}

/**
 * Unwraps a nullable union to the type it makes nullable.
 *
 * `Type.Union([Type.Object(...), Type.Null()])` and other `anyOf`/`oneOf`
 * nodes with exactly one non-null variant describe a value that is that
 * variant or `null`. Templates read such a value like the variant
 * (`trigger.payload.workflow.workflowName`), so schema walks see the variant.
 * The union's own `description` is kept. Any other node, including unions of
 * several shapes, is returned unchanged.
 *
 * @param node - The JSON Schema node
 * @returns The non-null variant, or `node` itself
 */
export function unwrapNullable(node: OutputSchema): OutputSchema {
  const variants = Array.isArray(node.anyOf) ? node.anyOf : Array.isArray(node.oneOf) ? node.oneOf : null;
  if (variants === null) return node;
  const nonNull = variants.filter(
    (variant): variant is OutputSchema =>
      variant !== null && typeof variant === "object" && !Array.isArray(variant) && variant.type !== "null",
  );
  if (nonNull.length !== 1 || nonNull.length === variants.length) return node;
  const [variant] = nonNull as [OutputSchema];
  return typeof node.description === "string" ? { ...variant, description: node.description } : variant;
}

/**
 * Reports whether a schema node is an object node (i.e. it can have children).
 *
 * A node counts as an object when its `type` is `"object"` or when it exposes a
 * `properties` map (regardless of `type`). Leaf/primitive nodes, unconstrained
 * `{}` nodes, and malformed nodes are not object nodes.
 *
 * This is the single classification rule shared by {@link walkSchemaPath} (to
 * decide whether to descend) and by the frontend autocomplete engine (to decide
 * whether a completion is terminal). Anchoring both on this one predicate keeps
 * completion and diagnostics from diverging.
 *
 * @param node - The schema node to inspect.
 * @returns True when the node is an object node, false for leaf/malformed nodes.
 */
export function isObjectSchemaNode(schema: OutputSchema): boolean {
  const node = unwrapNullable(schema);
  const properties = node.properties;
  const hasPropertiesMap = properties !== null && typeof properties === "object";
  return node.type === "object" || hasPropertiesMap;
}

/**
 * Unwraps a JSON Schema array node to its element (item) schema.
 *
 * A node counts as an array when its `type` is `"array"` or when it exposes an
 * `items` schema. The element schema is read from the `items` keyword, which for
 * a homogeneous array (the shape `Type.Array(X)` serializes to) is a single
 * schema object. Tuple form (`items` as an array of schemas) has no single
 * element type and yields `null`, as do leaf/object/malformed nodes.
 *
 * This is the array counterpart to {@link isObjectSchemaNode}/{@link walkSchemaPath}'s
 * object descent: those step into object `properties`, this steps into array
 * `items`. Kept as a shared, dependency-free helper so the frontend autocomplete
 * and any backend caller unwrap element types the same way.
 *
 * @param node - The schema node to inspect, or `null`/`undefined` when unavailable.
 * @returns The element schema, or `null` when the node is not a single-element array.
 */
export function unwrapArrayItems(schema: OutputSchema | null | undefined): OutputSchema | null {
  if (schema === null || schema === undefined || typeof schema !== "object") {
    return null;
  }
  const node = unwrapNullable(schema);
  const items = node.items;
  const isArrayNode = node.type === "array" || (items !== undefined && items !== null);
  if (!isArrayNode) {
    return null;
  }
  // Homogeneous array: `items` is a single schema object. Tuple form (an array
  // of per-position schemas) has no single element type.
  if (items === null || typeof items !== "object" || Array.isArray(items)) {
    return null;
  }
  return items as OutputSchema;
}

/**
 * Extracts the `properties` map from a schema node when the node is an object.
 *
 * A node counts as an object per {@link isObjectSchemaNode}. Returns `null` for
 * leaf/primitive, unconstrained, or malformed nodes, or when an object node
 * exposes no readable `properties` map.
 *
 * @param node - The schema node to inspect.
 * @returns The `properties` map, or `null` when the node is not an object.
 */
function getProperties(schema: OutputSchema): Record<string, unknown> | null {
  const node = unwrapNullable(schema);
  const properties = node.properties;
  const hasPropertiesMap = properties !== null && typeof properties === "object";
  if (!isObjectSchemaNode(node) || !hasPropertiesMap) {
    return null;
  }
  return properties as Record<string, unknown>;
}

/**
 * Lists the immediate child property names of a schema node.
 *
 * @param node - The resolved schema node.
 * @returns The `properties` keys when the node is an object, otherwise an empty array.
 */
function listChildren(node: OutputSchema): string[] {
  const properties = getProperties(node);
  return properties === null ? [] : Object.keys(properties);
}

/** Matches a single leading `{{ ... }}` template expression and captures its body. */
const SINGLE_TEMPLATE_EXPR = /^\s*\{\{\s*([^}]+?)\s*\}\}\s*$/;

/**
 * Resolves the element schema of an iterator's `items` expression.
 *
 * The iterator's `items` is a template expression resolving to an array (e.g.
 * `{{steps.fetch.result.messages}}` or `{{trigger.payload.rows}}`). This resolves
 * the referenced array's JSON Schema via the workflow `outputSchemas`, then
 * unwraps it to the array element schema so `{{item.<path>}}` completions can be
 * derived from the element's `properties`.
 *
 * Only plain single-expression `items` are supported (a lone `{{ ... }}` naming a
 * `steps.<slug>.result[.<path>]` or `trigger.payload[.<path>]`). Anything else -
 * a function call, a literal, a compound string, an unresolved reference, or a
 * non-array target - yields `null`, and the caller offers no `item` completions.
 *
 * Shared by the frontend autocomplete and the backend template validator.
 *
 * @param outputSchemas - The workflow's resolved output schemas
 * @param itemsExpr - The iterator's raw `items` field value
 * @returns The element JSON Schema, or `null` when it cannot be derived
 */
export function resolveIteratorItemSchema(
  outputSchemas: OutputSchemas | null | undefined,
  itemsExpr: string,
): OutputSchema | null {
  const match = SINGLE_TEMPLATE_EXPR.exec(itemsExpr);
  if (!match) return null;

  const inner = match[1]!.trim();
  // Reject function-call syntax and anything that is not a plain dot-path.
  // Step slugs may contain hyphens (e.g. "fetch-mails"), so hyphens are allowed
  // within segments alongside identifier characters.
  if (!/^[A-Za-z_$][A-Za-z0-9_$.-]*$/.test(inner)) return null;

  const parts = inner.split(".");
  let arraySchema: OutputSchema | null = null;

  if (parts[0] === "steps" && parts[2] === "result" && parts.length >= 3) {
    const slug = parts[1]!;
    const stepSchema = outputSchemas?.steps[slug];
    if (!stepSchema) return null;
    const walked = walkSchemaPath(stepSchema, parts.slice(3));
    arraySchema = walked.resolved && walked.node !== undefined ? walked.node : null;
  } else if (parts[0] === "trigger" && parts[1] === "payload") {
    const triggerSchema = outputSchemas?.trigger;
    if (!triggerSchema) return null;
    const walked = walkSchemaPath(triggerSchema, parts.slice(2));
    arraySchema = walked.resolved && walked.node !== undefined ? walked.node : null;
  } else {
    return null;
  }

  return unwrapArrayItems(arraySchema);
}

/**
 * How a control-flow node (`if` / `case`) decided, shown on the run page in
 * place of job logs (these nodes are evaluated inline, not as jobs).
 */
export interface ControlFlowEvaluation {
  /** The evaluated template (`if`: `condition.ref`, `case`: `match`). */
  expression: string;
  /**
   * The resolved value; null when the expression could not be resolved,
   * absent for runs recorded before values were kept.
   */
  value?: string | null;
  /** The branch taken. */
  branch: string;
  /** `if`: the comparison operator (`eq`, `in`, ...). */
  operator?: string;
  /** `if`: the operand the value was compared against. */
  operand?: unknown;
  /** `case`: true when no path matched and the fallback branch was taken. */
  fallback?: boolean;
}

/** Step summary included in workflow WebSocket events. */
export interface WorkflowStepSummary {
  slug: string;
  type: string;
  jobId?: string;
}

/** How a workflow's file relates to the version people approved. */
export interface WorkflowApproval {
  /** `approved`: the file is the approved version; `pending`: it was changed since; `none`: nothing is approved. */
  state: "approved" | "pending" | "none";
  /** Hash of the definition in the file; an approval names it, so nobody approves something they did not see. */
  hash: string;
  /** Number of the approved version, or null. */
  version: number | null;
  /** When it was approved (epoch ms), or null. */
  approvedAt: number | null;
  /**
   * Set while a renamed workflow waits for its approval (`state` is `none`): its earlier name, the version approved
   * under it, and whether its automatic starts were on. Approving takes over its versions, runs and that switch.
   */
  renamedFrom: { name: string; version: number | null; autoStart: boolean } | null;
}

/** A stored version of a workflow, as its history lists it. */
export interface WorkflowVersionSummary {
  number: number;
  /** When it was stored (epoch ms). */
  createdAt: number;
  /** When it was approved last (epoch ms), or null when nobody did (test runs). */
  approvedAt: number | null;
  /** Username of who approved it; null when unknown, or the caller may not approve. */
  approvedBy: string | null;
  /**
   * How it was approved last: saved in the editor, approved from the file,
   * taken over on update (`migration`), or restored from the history.
   */
  origin: "editor" | "file" | "migration" | "restore" | null;
  /** Whether it is the approved version, which runs use. */
  current: boolean;
}

/** The definition of one version, or of the workflow file. */
export interface WorkflowVersionDetail {
  hash: string;
  definition: object;
}

/** A workflow whose file is gone or invalid, but of which Palim still has versions or runs. */
export interface WorkflowWithoutFile {
  name: string;
  /** Number of the version that can be restored: the approved one, else the newest; null when none is stored. */
  version: number | null;
  /** Whether that version is approved. */
  approved: boolean;
  /** The invalid file that restoring overwrites, or null when the file is gone. */
  invalidFile: string | null;
  /** Number of its runs. */
  runs: number;
}

/** What is stored for a workflow besides its file, and is deleted with it. */
export interface StoredWorkflowData {
  runs: number;
  /** Those of the runs that are not finished; a workflow with any cannot be deleted. */
  activeRuns: number;
  versions: number;
}

/** WebSocket messages for workflow pipeline lifecycle events. */
export type WorkflowWebSocketEvent =
  | { type: "workflow_reload" }
  | {
      type: "workflow_started";
      workflowRunId: string;
      workflowName: string;
      /** Number of the definition version the run executes. */
      version?: number;
      /** Whether the run executes a definition nobody approved. */
      testRun?: boolean;
      steps: WorkflowStepSummary[];
    }
  | { type: "workflow_step_started"; workflowRunId: string; stepSlug: string; jobId: string }
  | {
      type: "workflow_step_completed";
      workflowRunId: string;
      stepSlug: string;
      jobId: string;
      chosenBranch?: string;
      /** Set for control-flow nodes (`if` / `case`). */
      evaluation?: ControlFlowEvaluation;
    }
  | { type: "workflow_step_dead"; workflowRunId: string; stepSlug: string }
  | {
      type: "workflow_step_failed";
      workflowRunId: string;
      stepSlug: string;
      /** The failed job; empty for a step the run interrupted when it failed (e.g. one waiting on a signal). */
      jobId: string;
      error: string;
    }
  | {
      type: "workflow_step_waiting";
      workflowRunId: string;
      stepSlug: string;
      event: string;
      inputSchema?: Record<string, unknown> | null;
    }
  | { type: "workflow_step_resumed"; workflowRunId: string; stepSlug: string; signalEvent: string }
  | { type: "workflow_completed"; workflowRunId: string }
  | { type: "workflow_failed"; workflowRunId: string; failedStep: string; error: string }
  | { type: "workflow_run_removed"; workflowRunId: string; workflowName?: string }
  | { type: "workflow_deleted"; workflowName: string };

/**
 * Why a workflow file is not loaded: invalid JSON5, a schema or graph error,
 * or a `name` another file already uses. Returned by
 * `GET /ext/workflows/meta/load-errors`.
 */
export interface WorkflowLoadError {
  /** File name relative to the workflows directory. */
  file: string;
  /** The `name` field of the file, when it could be read. */
  name?: string;
  /** Human-readable reason, the same text the server log shows. */
  error: string;
  /**
   * Name of the workflow this file defined before the failed reload. Set when
   * an edit broke a loaded workflow, which is then no longer available (its
   * triggers stop firing) until the file is fixed.
   */
  unloaded?: string;
}

/** Pattern of a signal event name (`waitFor.event`, and an `emit` event once resolved). */
export const EVENT_NAME_PATTERN = "^[a-z][a-z0-9._-]*$";

/**
 * Pattern of an `emit` step's `event` field: an event name in which any part
 * may be a `{{template}}` expression, e.g. `order.{{trigger.payload.kind}}` or
 * `{{steps.vars.result.event_name}}`. The resolved name must match
 * {@link EVENT_NAME_PATTERN}; the emit step checks that when it runs.
 */
export const EMIT_EVENT_PATTERN = "^(?:[a-z]|\\{\\{[^}]*\\}\\})(?:[a-z0-9._-]|\\{\\{[^}]*\\}\\})*$";
