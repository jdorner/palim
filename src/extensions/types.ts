/**
 * Extension system public API - the types extension authors interact with.
 *
 * Internal types used by the registry and context factory live in
 * `internalTypes.ts` and should not be imported by extensions.
 */

import type { AgentEvent, AgentMessage, AgentTool, ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type Static, type TObject, type TSchema, Type } from "@sinclair/typebox";
import type { FlowProducer } from "bunqueue/client";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import type { Context } from "elysia";
import type { CommandContext, ExecResult, IFileSystem } from "just-bash";
import type { Logger } from "logging";
// Core/shared public types are re-exported through ./publicTypes using relative
// paths so this module (aliased @ext/types) stays resolvable by external
// extensions without any @src/@shared alias. See ./publicTypes for the rationale.
import type {
  ConnectionInfo,
  ConnectionResolveOptions,
  ConnectionTypeDefinition,
  ConnectionTypeInfo,
  ConnectionUsageItem,
  HitlApi,
  IdentityApi,
  JobInfo,
  JobProcessor,
  ManagedQueueOptions,
  ManagedQueuePort,
  ModelIntent,
  PortalApi,
  PresentTypeDefinition,
  QueueJob,
  QueueJobLogs,
  ResolvedConnection,
  SchedulerInfo,
  SelfReferenceOrder,
  SessionStorePort,
  SetSecretOptions,
  SkillEntry,
  StepIconName,
  StepTypeCategory,
  StepTypeInfo,
  TriggerTypeInfo,
  WebSocketMessage,
} from "./publicTypes";

export type { Logger } from "logging";

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Secrets schema
// ---------------------------------------------------------------------------

/**
 * Schema for a single secret entry definition within an extension's `secretsSchema`.
 * Defines the key name, description, whether it is required, and an optional grouping label.
 */
export const SecretSchemaEntrySchema = Type.Object({
  key: Type.String({ minLength: 1, maxLength: 64, pattern: "^[A-Z][A-Z0-9_]*$" }),
  description: Type.String({ minLength: 1, maxLength: 200 }),
  required: Type.Boolean(),
  group: Type.Optional(Type.String({ minLength: 1, maxLength: 50 })),
});

/** A single secret entry definition within an extension's `secretsSchema`. */
export type SecretSchemaEntry = Static<typeof SecretSchemaEntrySchema>;

/**
 * Schema for the full secrets schema array (max 20 entries per extension).
 */
export const SecretsSchemaSchema = Type.Array(SecretSchemaEntrySchema, { maxItems: 20 });

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

/** Schema for a single navigation entry declared in an extension manifest. */
export const NavigationEntrySchema = Type.Object({
  label: Type.String({ minLength: 1, maxLength: 50 }),
  route: Type.String({ minLength: 1, maxLength: 128, pattern: "^/" }),
  icon: Type.String({ minLength: 1, maxLength: 64 }),
  order: Type.Integer({ minimum: 0, maximum: 999 }),
  badgeKey: Type.Optional(Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-zA-Z][a-zA-Z0-9_.:-]*$" })),
  iconColor: Type.Optional(Type.String({ minLength: 1, maxLength: 128 })),
});

/**
 * Schema for a Svelte page declared by an extension. The page is compiled when
 * the extension activates and rendered at `/ext-page/<extension>/<id>`.
 */
export const UiPageSchema = Type.Object({
  id: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z0-9][a-z0-9-]*$" }),
  title: Type.String({ minLength: 1, maxLength: 50 }),
  entry: Type.String({ minLength: 1, maxLength: 256, pattern: "^ui/.+\\.svelte$" }),
});

/**
 * Schema for a chat card renderer declared by an extension. The component is
 * compiled like a page and renders the body of cards of the type
 * `<extension>:<type>`, which the extension registers with `ctx.present.register`.
 */
export const UiPresenterSchema = Type.Object({
  /** Type name within the extension (the card type is `<extension>:<type>`). */
  type: Type.String({ minLength: 1, maxLength: 63, pattern: "^[a-z][a-z0-9-]*$" }),
  /** The card body component, e.g. `ui/TableCard.svelte`. */
  entry: Type.String({ minLength: 1, maxLength: 256, pattern: "^ui/.+\\.svelte$" }),
  /** Header icon, a name from the icon registry (as in `navigation[].icon`). */
  icon: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
  /**
   * The card's "Open" link: one of the extension's pages and a sub-path in
   * which `{ref}` stands for the URL-encoded ref (e.g. `{ page: "tables", path: "t/{ref}" }`).
   * `query` names fields of the entry's `data` that the link carries as query
   * parameters (strings as they are, other values as JSON), so the page can
   * open the view the card shows.
   */
  link: Type.Optional(
    Type.Object({
      page: Type.String({ minLength: 1, maxLength: 64, pattern: "^[a-z0-9][a-z0-9-]*$" }),
      path: Type.Optional(Type.String({ maxLength: 256 })),
      query: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 64, pattern: "^[A-Za-z][A-Za-z0-9_-]*$" }), {
          maxItems: 8,
        }),
      ),
    }),
  ),
});

/** Schema for the ui field in an extension manifest. */
export const ExtensionUiSchema = Type.Object({
  navigation: Type.Array(NavigationEntrySchema, { maxItems: 10 }),
  pages: Type.Optional(Type.Array(UiPageSchema, { maxItems: 10 })),
  presenters: Type.Optional(Type.Array(UiPresenterSchema, { maxItems: 10 })),
});

/** TypeBox schema for runtime validation of extension manifests. */
export const ExtensionManifestSchema = Type.Object({
  name: Type.String({ minLength: 1, pattern: "^[a-z][a-z0-9-]*$" }),
  version: Type.String({ minLength: 1 }),
  description: Type.Optional(Type.String()),
  dependencies: Type.Optional(Type.Array(Type.String())),
  settingsSchema: Type.Optional(Type.Any()),
  secretsSchema: Type.Optional(SecretsSchemaSchema),
  core: Type.Optional(Type.Boolean()),
  // Any string: a blank one means "not deprecated" and must not stop the extension from loading.
  deprecated: Type.Optional(Type.String()),
  ui: Type.Optional(ExtensionUiSchema),
});

/** Metadata every extension must expose. */
export type ExtensionManifest = Static<typeof ExtensionManifestSchema> & {
  /** Optional TypeBox TObject schema defining configurable settings for this extension. */
  settingsSchema?: TObject;
  /** Optional array of secret entry definitions for this extension. Max 20 entries. */
  secretsSchema?: SecretSchemaEntry[];
  /** When true, the extension is considered core infrastructure and cannot be disabled. */
  core?: boolean;
  /**
   * Marks the extension as deprecated: one sentence with the reason and what to
   * use instead (e.g. "Use error-workflow instead."). The extension keeps working;
   * the UI shows a badge with this text. External extensions read it from
   * package.json (`deprecated: pkg.deprecated`), where the extension hub reads it too.
   */
  deprecated?: string;
  /** Optional UI contributions: sidebar navigation entries, Svelte pages, and chat card renderers. */
  ui?: Static<typeof ExtensionUiSchema>;
};

// ---------------------------------------------------------------------------
// Agent events
// ---------------------------------------------------------------------------

/** Event types originating from the pi-agent-core lifecycle. */
export type AgentLifecycleEventType =
  | "before_agent_start"
  | "agent_start"
  | "agent_end"
  | "message_start"
  | "message_end"
  | "message_update"
  | "tool_execution_start"
  | "tool_execution_end"
  | "turn_start"
  | "turn_end";

/** Event types emitted by extensions (domain events, not tied to agent lifecycle). */
export type DomainEventType =
  | "webhook:received"
  | "workflow:step_failed"
  | "filewatcher:detected"
  | "scheduler:fired"
  | "settings:changed"
  | "secrets:changed";

/** All event types the event bus can dispatch and subscribe to. */
export type EventType = AgentLifecycleEventType | DomainEventType;

/** Optional routing context attached to agent events (e.g. source extension + chat ID). */
export type AgentEventContext = ({ source: string; id: string } & Record<string, unknown>) | undefined;

/** A domain event emitted by extensions (not tied to agent lifecycle). */
export interface DomainEvent {
  type: DomainEventType;
  context?: AgentEventContext;
  [key: string]: unknown;
}

/** An agent event enriched with optional routing context, or a domain event, or a before-agent-start event. */
export type EventParam = (AgentEvent & { context?: AgentEventContext }) | DomainEvent | BeforeAgentStartEvent;

/** Callback invoked when an event fires. */
export type EventCallback = (event: EventParam) => void | Promise<void>;

/**
 * Maps event type literals to their strongly-typed event payloads.
 * Used by the overloaded {@link ExtensionContext.on} to provide type-safe callbacks.
 */
export interface EventMap {
  before_agent_start: BeforeAgentStartEvent;
  "settings:changed": SettingsChangedEvent;
  "secrets:changed": SecretsChangedEvent;
}

// ---------------------------------------------------------------------------
// Settings-changed event
// ---------------------------------------------------------------------------

/** Event dispatched when an extension's settings are updated via the API. */
export interface SettingsChangedEvent {
  type: "settings:changed";
  /** Name of the extension whose settings changed. */
  extensionName: string;
  /** The merged settings values after the update. */
  values: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Secrets-changed event
// ---------------------------------------------------------------------------

/** Event dispatched when an extension's secrets are created, updated, or deleted via the API. */
export interface SecretsChangedEvent {
  type: "secrets:changed";
  /** Name of the extension whose secrets changed. */
  extensionName: string;
  /** Keys that were created or updated. */
  updatedKeys: string[];
  /** Keys that were deleted. */
  deletedKeys: string[];
}

// ---------------------------------------------------------------------------
// Before-agent-start event
// ---------------------------------------------------------------------------

/**
 * Event dispatched before the agent begins execution.
 * Extensions can mutate `systemPrompt` and `messages` to influence the agent run.
 */
export interface BeforeAgentStartEvent {
  type: "before_agent_start";
  /** Which queue triggered this agent run. */
  queue: "agents" | "chat";
  /** The assembled system prompt - extensions may mutate this. */
  systemPrompt: string;
  /** The full conversation messages loaded from the session - extensions may mutate this array. */
  messages: AgentMessage[];
  /** Session ID for the upcoming run. */
  sessionId: string;
  /** Optional routing context (source extension, chat ID, etc.). */
  context?: AgentEventContext;
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

/** HTTP methods supported for extension routes. */
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Handler for an extension-registered HTTP route. */
export type RouteHandler = (ctx: Context) => Response | Promise<Response>;

// ---------------------------------------------------------------------------
// Abstract route registration surface for wiring extension routes into the
// HTTP server. Hides Elysia internals from the extension system.
// ---------------------------------------------------------------------------

/**
 * Minimal route registration surface for wiring extension routes into the HTTP server.
 * Routes may be registered and unregistered at any time, including after the server listens.
 */
export interface RouteRegistry {
  /** Register a single HTTP route handler for an extension. */
  registerRoute(method: HttpMethod, path: string, handler: RouteHandler, options?: RouteOptions): void;
  /** Remove a previously registered route (no-op if unknown). */
  unregisterRoute(method: HttpMethod, path: string): void;
}

/**
 * Options passed through to the underlying HTTP server route definition.
 * Maps to Elysia route-level configuration (e.g. skipping body parsing).
 */
export interface RouteOptions {
  /**
   * Controls body parsing behavior.
   * Set to `"none"` to skip body parsing entirely (raw request body).
   * Can also be a specific content type like `"json"`, `"text"`, `"formdata"`, `"urlencoded"`.
   */
  parse?: "none" | "json" | "text" | "formdata" | "urlencoded" | string;
  /**
   * Serve this route without bearer-token authentication. Use only for
   * machine- or browser-facing callbacks that verify the caller themselves
   * (webhook signatures, OAuth `state` nonces). Requests to a disabled
   * extension are still rejected.
   */
  public?: boolean;
  /**
   * Set to `false` to exempt the route from the server's request limit (60 per
   * minute and IP for callers without a Palim login). Use only for a public
   * route that limits refused callers itself, or its credentials can be guessed
   * at full speed.
   */
  rateLimit?: false;
}

// ---------------------------------------------------------------------------
// Connection usage
// ---------------------------------------------------------------------------

/**
 * Reports what of an extension uses a connection (see
 * `ctx.connections.registerUsageProvider`).
 *
 * @param connection - Connection name
 * @returns The items that use it (empty when none)
 */
export type ConnectionUsageProvider = (connection: string) => ConnectionUsageItem[] | Promise<ConnectionUsageItem[]>;

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

/**
 * Union of types that {@link ExtensionContext.getConfig} can produce
 * after auto-coercing a raw env-var string.
 */
export type ConfigValue = string | number | boolean | Record<string, unknown> | unknown[];

// ---------------------------------------------------------------------------
// Core queues
// ---------------------------------------------------------------------------

/** Names of core (non-extension) queues. */
export type CoreQueueName = "agents" | "chat";

/** Event types emitted by managed queues. */
export type QueueEventName = "active" | "completed" | "failed" | "stalled";

// ---------------------------------------------------------------------------
// Custom workflow step types
// ---------------------------------------------------------------------------

/**
 * Context passed to a custom step type handler during execution.
 * Provides template resolution, logging, and filesystem access.
 */
export interface StepExecutionContext {
  /**
   * Resolve `{{...}}` template expressions in a string using the workflow's
   * template context (trigger payload, previous step results, env vars, secrets, step configs).
   *
   * @param template - The template string with `{{...}}` expressions
   * @param overrides - Optional values overlaid onto the template context for
   *   this call only. `stepResults` entries replace the same-slug entries of
   *   the run's accumulated step results (the shared context is never mutated).
   * @returns The resolved string and any resolution warnings
   */
  resolveTemplate(
    template: string,
    overrides?: StepTemplateOverrides,
  ): Promise<{ resolved: string; warnings: string[] }>;

  /** Logger scoped to the current step execution. */
  readonly log: Logger;

  /** Absolute path to the agent's working directory. */
  readonly workDir: string;

  /**
   * Virtual filesystem scoped to the agent working directory ({@link workDir}).
   *
   * Mirrors the `fs` available to sandbox command handlers (`CommandContext.fs`),
   * exposing the same async, Node-fs-like {@link IFileSystem} API (`readFile`,
   * `writeFile`, `mkdir`, `readdir`, `stat`, `rm`, etc.). Paths are resolved
   * relative to the work-directory root of this filesystem, so use paths like
   * `"outbox/report.xlsx"` (or an absolute path within the same root) rather
   * than the sandbox-absolute `/home/user/work/...` prefix used by the shell.
   *
   * Prefer this over `node:fs`/`Bun.file` in step handlers: it keeps file
   * access scoped to the work directory and consistent with the sandbox.
   */
  readonly fs: IFileSystem;

  /**
   * Log a message to the job's persistent log (visible in the web UI).
   *
   * @param message - The message to log
   */
  jobLog(message: string): Promise<void>;

  /**
   * Aborted when the step's job is cancelled (the user cancelled the step or
   * its run, or the run failed while the step ran). Its `reason` is an `Error`
   * saying why. A handler doing long work should pass it on (to `fetch`, a
   * sandbox shell's `exec`, a subprocess) or check it, and stop. A handler that
   * ignores it runs to the end, but its result is discarded and the step fails
   * with the cancel reason anyway.
   */
  readonly signal?: AbortSignal;

  /** The workflow run ID this step belongs to (available for run-aware handlers). */
  readonly workflowRunId?: string;

  /**
   * Hands out the access data of a connection for this step's workflow: the
   * engine resolves it as consumer `workflow:<name>`, so the connection's
   * consumers must allow the workflow. Every secret read is audited. Use it
   * for a config field built with `connectionField()`.
   *
   * @param name - Connection name (the field's value)
   * @param capabilities - Capabilities the step needs; a connection without one of them is refused
   * @returns The connection with its secrets decrypted
   * @throws If there is no such connection, its type is not available or lacks a capability, the workflow is not allowed, or the vault is off
   */
  resolveConnection?(name: string, capabilities?: readonly string[]): Promise<ResolvedConnection>;

  /** The slug of the step being executed (available for self-referencing handlers). */
  readonly stepSlug?: string;

  /**
   * Results of the run's steps accumulated so far, keyed by slug. Inside an
   * iterator body this includes the results of body steps from the previous
   * iteration (including this step's own previous result), since body results
   * are only overwritten when a step completes again.
   */
  readonly stepResults?: Readonly<Record<string, unknown>>;
}

/**
 * Per-call overrides for {@link StepExecutionContext.resolveTemplate}.
 */
export interface StepTemplateOverrides {
  /** Step results overlaid onto the run's accumulated results, keyed by slug. */
  stepResults?: Record<string, unknown>;
}

/**
 * Context passed to the function form of {@link StepTypeHandler.outputSchema}
 * when a step's schema is resolved within a workflow.
 */
export interface OutputSchemaContext {
  /**
   * Resolves the schema of a template reference within the workflow, so a
   * step's output can inherit the shape of a value it copies.
   *
   * Supported references are `steps.<slug>.result[.<path>]` and
   * `trigger.payload[.<path>]` (without braces). Returns `undefined` when the
   * reference is not supported, the referenced schema is unknown, or the path
   * does not resolve (including self-references and cycles).
   *
   * @param expr - The reference expression, e.g. `steps.fetch.result.data`
   * @returns The referenced (JSON) schema, or `undefined` when unknown
   */
  resolveReferenceSchema(expr: string): TSchema | undefined;
}

/**
 * Result of a pre-transition input validation check performed by the
 * succeeding step's handler before the preceding step completes.
 *
 * When validation fails, the diagnostics are fed back to the producing agent
 * as a repair prompt, giving it a chance to self-correct before the workflow
 * advances.
 */
export interface StepInputValidation {
  /** Whether the output is acceptable for the next step. */
  valid: boolean;
  /**
   * Diagnostic messages explaining what's wrong. Fed back to the producing
   * agent as repair instructions when `valid` is `false`.
   */
  diagnostics?: string[];
}

/** A problem in a step's config found by {@link StepTypeHandler.validateConfig}. */
export interface StepConfigIssue {
  /** Dotted path of the config field the problem is about (e.g. `password`). */
  field: string;
  /** What is wrong and how to fix it, written for the workflow author. */
  message: string;
}

/**
 * Handler for a custom workflow step type registered by an extension.
 *
 * Extensions call {@link ExtensionContext.registerStepType} during initialization
 * to make a new step type available in workflow definitions. The workflow engine
 * dispatches to the handler when a step with the matching type is encountered.
 */
export interface StepTypeHandler {
  /** TypeBox schema for validating the step definition (excluding `slug` and `type`). */
  schema: TObject;

  /** Human-readable label for the step type (shown in UI dropdowns and graph nodes). */
  label: string;

  /**
   * Optional one- or two-sentence explanation of what the step does, shown in
   * the workflow editor's step picker. English; translated in the client via
   * the extension catalog key `steps.<type>.description`.
   */
  description?: string;

  /**
   * Optional Markdown usage reference for workflow authors (and the agent):
   * a JSON5 example, field semantics beyond the schema's field descriptions,
   * and runtime behavior. Shown by the sandbox `workflow step-types <type>`
   * command and searched by `workflow step-types --search`. English only.
   * Config fields and the output shape are rendered from `schema` and
   * `outputSchema`, so don't repeat them here.
   */
  docs?: string;

  /**
   * Optional icon identifier for graph node and palette rendering.
   *
   * Must be one of the {@link StepIconName} keys registered in the frontend
   * icon registry (`frontend/src/lib/ui/iconRegistry.ts`), e.g. `"RobotIcon"` or
   * `"LinkIcon"`. This is NOT an emoji or arbitrary string. When omitted, the
   * UI falls back to a generic gear icon.
   */
  icon?: StepIconName;

  /**
   * When true, indicates this step type is a terminal node that never produces
   * a successor. The workflow graph will not render an outgoing edge or an
   * "add step" button after terminal steps.
   */
  terminal?: boolean;

  /**
   * When true, the step may reference its own result
   * (`{{steps.<own-slug>.result...}}`): values it set earlier in the same
   * execution (see {@link resolvedSelfFields}) or, inside an iterator body, the
   * value from the previous pass. The handler must give such references a
   * defined value on the first pass (e.g. `set-variables` supplies zero values),
   * since no previous result exists yet. The editor offers self-references only
   * for these step types, and the validator warns about them for all others.
   */
  selfReference?: boolean;

  /**
   * For `selfReference` step types that set their result fields one by one in
   * the order of a config list (e.g. `set-variables`:
   * `{ list: "variables", name: "name" }`). Outside an iterator body, a field
   * inside list item `i` may then reference the fields set by the items before
   * it; the validator accepts exactly those and the editor offers exactly those.
   */
  selfReferenceOrder?: SelfReferenceOrder;

  /**
   * Optional palette category hint for the workflow editor's "Add Step" menu.
   *
   * This is a UI-only grouping and does NOT affect engine execution semantics
   * (it is independent of the engine's inline-evaluated control-flow nodes like
   * `if`/`case`). When set to `"control-flow"`, the editor lists this step type
   * under the "Control Flow" section instead of the default action group. When
   * omitted, the step type appears in the default (action) group.
   */
  category?: StepTypeCategory;

  /**
   * Optional TypeBox schema describing the expected shape of input data from
   * the preceding step. Used by the workflow engine to validate the preceding
   * step's output BEFORE the transition occurs, enabling agent self-repair.
   *
   * When provided, the engine uses `Value.Check()` against this schema and
   * formats `Value.Errors()` into diagnostics that are fed back to the
   * producing agent for repair.
   */
  inputSchema?: TSchema;

  /**
   * Optional description of the shape of the result this step produces.
   * Serialized to JSON Schema by the registry and surfaced through
   * {@link StepTypeInfo.outputSchema} so the editor can complete and validate
   * `{{steps.<slug>.result.<path>}}` references. When omitted, the step type
   * is treated as having no declared output schema, with no runtime effect
   * (the step produces the same runtime result and step status as before).
   *
   * Two forms are supported:
   * - A static TypeBox `TSchema`: the shape is fixed for every step of this type.
   * - A function `(stepDef) => TSchema | undefined`: the shape is derived from
   *   the step's own configuration. This lets a step whose result structure
   *   depends on config (e.g. a classifier whose result keys mirror the
   *   configured questions) expose an accurate, per-instance schema so the
   *   editor can complete and validate deep result paths. The function is
   *   called with the serialized step definition (fields flat, `slug`/`type`
   *   included) and MUST be pure and defensive: during editing it may receive a
   *   partial or invalid config, in which case it should return a sensible base
   *   schema or `undefined` rather than throw. A thrown error is caught and
   *   treated as `undefined` (no schema). When the registry serializes the step
   *   TYPE for the palette (no instance config exists yet), the function is
   *   invoked with an empty object `{}`, so it should return a generic base
   *   shape for that case. When resolved within a workflow, the function also
   *   receives an {@link OutputSchemaContext} for looking up the schemas of
   *   other steps' results (absent for the palette).
   */
  outputSchema?: TSchema | ((stepDef: Record<string, unknown>, ctx?: OutputSchemaContext) => TSchema | undefined);

  /**
   * Validate that data produced by the preceding step conforms to semantic
   * expectations of this step.
   *
   * Called by the workflow engine BEFORE the preceding step completes, giving
   * the producing step (typically an agent) a chance to repair its output.
   * Only invoked when the preceding step is an agent step.
   *
   * The default validation (when this method is not provided) uses
   * {@link inputSchema} with TypeBox `Value.Check` / `Value.Errors`.
   * Override this method for domain-specific checks beyond structural
   * validation (e.g. verifying column keys match the step config).
   *
   * @param output - The raw output from the preceding step
   * @param stepDef - This step's definition (for checking config-specific invariants)
   * @returns Validation result with diagnostics on failure
   */
  validateInput?(output: unknown, stepDef: Record<string, unknown>): StepInputValidation | Promise<StepInputValidation>;

  /**
   * Check rules about the step's own config that the {@link schema} cannot
   * express, such as fields that conflict with each other (e.g. a password
   * given together with a connected-account auth mode) or references to
   * things that do not exist (e.g. an unknown data table).
   *
   * Called at authoring time (`workflow validate`/`write`, editor warnings)
   * only after the config passes {@link schema}, with the config fields
   * (`slug`, `type`, and `outputSchema` removed). Template expressions are
   * still unresolved; skip templated values. Must be free of side effects and
   * must not throw; it may read current state (e.g. the tables that exist
   * now). A thrown error is ignored. Issues are shown as warnings, not
   * errors, since the referenced state can change before the workflow runs.
   * The handler should still enforce the same rules in {@link execute}, since
   * a run does not repeat this check.
   *
   * @param config - The step's config fields, already valid against {@link schema}
   * @returns One entry per problem; an empty array when the config is consistent
   */
  validateConfig?(config: Record<string, unknown>): StepConfigIssue[];

  /**
   * Execute the custom step logic.
   *
   * @param stepDef - The full step definition object from the workflow JSON5
   * @param ctx - Execution context with template resolution, logging, and workDir access
   * @returns The step result value (passed to subsequent steps via `{{steps.<slug>.result}}`)
   */
  execute(stepDef: Record<string, unknown>, ctx: StepExecutionContext): Promise<unknown>;
}

// `StepTypeCategory` and `StepTypeInfo` (the serialized step type metadata the
// registry ships to the editor) are defined once in shared/extensions.ts and
// re-exported below via ./publicTypes.

// ---------------------------------------------------------------------------
// Workflow trigger types
// ---------------------------------------------------------------------------

/**
 * A workflow trigger type registered by an extension via
 * {@link ExtensionContext.triggerTypes}. Workflows pick it as `trigger.type`;
 * the extension starts them with `ctx.triggerTypes.fire()`.
 */
export interface TriggerTypeDefinition {
  /** Human-readable label (shown in the trigger panel and on the trigger node). Translatable via `triggers.<type>.label`. */
  label: string;
  /** Optional one-line explanation of when the trigger fires. Translatable via `triggers.<type>.description`. */
  description?: string;
  /**
   * Optional Markdown reference for workflow authors (when it fires, what the
   * payload holds, an example). Shown by `workflow trigger-types <type>`.
   */
  docs?: string;
  /** Optional icon identifier from the shared icon registry (as for step types). */
  icon?: StepIconName;
  /**
   * TypeBox schema of the payload passed to `fire()`, available to workflows as
   * `{{trigger.payload}}`. Drives editor autocomplete and template validation.
   * A workflow may still override it with its own `trigger.outputSchema`.
   */
  outputSchema?: TSchema;
  /**
   * Lists the refs a workflow may pick as `trigger.ref` (e.g. the names of the
   * extension's feeds). When given, every workflow of this type must name one,
   * and `fire()` starts only the workflows whose ref matches. When absent,
   * `trigger.ref` is not allowed and `fire()` starts every workflow of the type.
   *
   * Called for editor dropdowns and save-time checks; a throw counts as
   * "refs unknown" (the ref is then not checked).
   *
   * @returns The available refs
   */
  refs?: () => string[] | Promise<string[]>;
  /**
   * Tells why the extension currently does not fire this trigger (e.g. it is
   * switched off in the extension's settings), or returns null while it fires
   * normally. A reason is shown as a warning on every workflow of the type.
   * It is only informational: pausing is up to the extension, which simply
   * does not call `fire()`.
   *
   * @returns The reason (English), or null when the trigger is active
   */
  pausedReason?: () => string | null;
}

/** Options for {@link ExtensionContext.triggerTypes}`.fire()`. */
export interface TriggerFireOptions {
  /** Only start workflows whose `trigger.ref` equals this (required for trigger types with `refs`). */
  ref?: string;
  /**
   * User the started runs are attributed to. Defaults to the user of the job
   * or request `fire()` is called from, if any; otherwise the runs are unowned.
   */
  initiatorUserId?: string;
}

// ---------------------------------------------------------------------------
// Workflow dispatch
// ---------------------------------------------------------------------------

/**
 * Result returned by {@link ExtensionContext.workflows.dispatch}.
 * Contains the IDs needed to track the dispatched workflow run.
 */
export interface WorkflowDispatchResult {
  /** Unique identifier for the created workflow run. */
  workflowRunId: string;
  /** Job IDs for each step in the dispatched workflow (in execution order). */
  jobIds: string[];
}

// ---------------------------------------------------------------------------
// Agent execution
// ---------------------------------------------------------------------------

/**
 * Result of an agent run: returned by `ctx.agent.run` and by the core
 * `runAgent` processor (`src/jobs/agentProcessor.ts`), which re-exports it.
 */
export interface AgentProcessorResult {
  /** The assistant's final text response. */
  answer: string;
  /** The agent's final state snapshot. */
  state: unknown;
  /** Completion timestamp (ms). */
  timestamp: number;
}

/** Options for {@link ExtensionContext.runAgent}. */
export interface RunAgentOptions {
  /** System prompt for the agent. */
  systemPrompt: string;
  /** Tool names to make available (core resolves from registered tools). */
  tools?: string[];
  /** Skill names to mount in the agent's shell. */
  skills?: string[];
  /**
   * Thinking level for this run. Omit it to use the reasoning level the
   * operator configured for the intent (Settings → Models); set it only when
   * the task needs a specific level regardless of that setting.
   */
  thinkingLevel?: ThinkingLevel;
  /** Session ID for conversation context. */
  sessionId: string;
  /**
   * Model intent hint. When provided, uses the intent-specific model
   * (if configured) instead of the global default.
   */
  intent?: ModelIntent;
  /** Callback invoked for each agent lifecycle event. */
  onAgentEvent?: (event: AgentEvent) => void;
}

// ---------------------------------------------------------------------------
// Queue event callback
// ---------------------------------------------------------------------------

/** Callback type for queue event subscriptions. */
export type QueueEventCallback = (data: { jobId: string; failedReason?: string; job: JobInfo | null }) => void;

// ---------------------------------------------------------------------------
// ExtensionContext
// ---------------------------------------------------------------------------

/** Scoped interface an extension receives during {@link Extension.initialize}. */
export interface ExtensionContext {
  /** Pre-scoped logger for this extension (named `ext:{extensionName}`). */
  readonly log: Logger;

  /** Filesystem paths relevant to extension operation. */
  readonly paths: {
    /** Absolute path to the agent's working directory. */
    readonly work: string;
    /** Absolute path to the data directory (databases, generated content). */
    readonly data: string;
    /** Absolute path to the extensions directory. */
    readonly extensions: string;
  };

  // -------------------------------------------------------------------------
  // Tools
  // -------------------------------------------------------------------------

  /** Agent tool registration and discovery. */
  readonly tools: {
    /** Register an additional agent tool. */
    register(tool: AgentTool): void;
    /**
     * Returns all registered tool names (core + extensions) from enabled extensions.
     * The list is not sorted - callers should sort if needed.
     */
    names(): string[];
  };

  // -------------------------------------------------------------------------
  // Routes
  // -------------------------------------------------------------------------

  /** HTTP route registration (path auto-prefixed with `/ext/{extensionName}/`). */
  readonly routes: {
    register(method: HttpMethod, path: string, handler: RouteHandler, options?: RouteOptions): void;
  };

  /** Identity of the user behind an incoming HTTP request. */
  readonly auth: {
    /**
     * Returns the id of the user who made a request to one of this extension's
     * routes, for recording who created or changed something. The id comes from
     * the principal established by the core auth check.
     *
     * @param request - The incoming request (`reqCtx.request` in a route handler)
     * @returns The requesting user's id, or `undefined` when the request is
     *   unauthenticated (e.g. a `{ public: true }` route or auth disabled)
     */
    requestUserId(request: Request): string | undefined;
    /**
     * Returns the username of the user who made a request to one of this
     * extension's routes, for messages that name them (e.g. "Cancelled by
     * alice"). Record ownership with {@link requestUserId}, not the username.
     *
     * @param request - The incoming request
     * @returns The requesting user's username, or `undefined` when the request is unauthenticated
     */
    requestUsername(request: Request): string | undefined;
    /**
     * Whether the user who made a request holds the built-in `admin`
     * (superuser) role, for data only the owner or an admin may see.
     *
     * @param request - The incoming request
     * @returns True for an admin; false otherwise, including unauthenticated requests
     */
    requestIsAdmin(request: Request): boolean;
    /**
     * Whether the user who made a request holds a permission (admins hold all),
     * for a check that depends on more than the route.
     *
     * @param request - The incoming request
     * @param permission - The permission, e.g. `workflows:manage`
     * @returns True when the user holds it; false otherwise, including unauthenticated requests
     */
    requestHasPermission(request: Request, permission: string): boolean;
  };

  // -------------------------------------------------------------------------
  // Queues
  // -------------------------------------------------------------------------

  /** Job queue management, introspection, and event subscription. */
  readonly queues: {
    /**
     * Create a managed job queue with scheduling support.
     * Name is auto-prefixed with `{extensionName}:`.
     *
     * @param name - Queue name (will be prefixed)
     * @param processor - Function that processes each job
     * @param opts - Optional queue/worker configuration
     * @returns A managed queue instance
     */
    create<T = unknown, R = unknown>(
      name: string,
      processor: JobProcessor<T, R>,
      opts?: ManagedQueueOptions,
    ): ManagedQueuePort<T>;

    /**
     * Get the names of all registered queues (core + extension).
     * Core queues are returned as-is ("agents", "chat"). Extension queues
     * are returned with their full prefixed name ("extensionName:queueSuffix").
     */
    names(): string[];

    /**
     * Subscribe to events on a queue.
     * Accepts both core queue names (`"agents"`, `"chat"`) and full extension
     * queue names (e.g. `"converter:jobs"`).
     */
    onEvent(queueName: string, event: QueueEventName, callback: QueueEventCallback): void;

    /**
     * Unsubscribe a previously registered event handler from a queue.
     * Accepts both core queue names (`"agents"`, `"chat"`) and full extension
     * queue names (e.g. `"converter:jobs"`).
     */
    offEvent(queueName: string, event: QueueEventName, callback: QueueEventCallback): void;

    /**
     * Read log entries from a job on any queue.
     *
     * @param queueName - Queue name (core or extension-prefixed)
     * @param jobId - The job ID to read logs for
     * @returns The job's log entries and count
     */
    getJobLogs(queueName: string, jobId: string): Promise<QueueJobLogs>;

    /**
     * Get the shared {@link FlowProducer} instance for creating job flows/chains.
     *
     * @returns The shared FlowProducer (embedded mode)
     */
    getFlowProducer(): FlowProducer;
  };

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  /** Event bus for subscribing to and emitting lifecycle/domain events. */
  readonly events: {
    /** Subscribe to a typed event on the shared event bus (provides narrowed payload). */
    on<K extends keyof EventMap>(type: K, callback: (event: EventMap[K]) => void | Promise<void>): void;
    /** Subscribe to an event on the shared event bus. */
    on(type: EventType, callback: EventCallback): void;

    /** Emit a domain event onto the shared event bus. */
    emit(event: EventParam): void;
  };

  // -------------------------------------------------------------------------
  // Config
  // -------------------------------------------------------------------------

  /** Extension configuration (env vars, persisted settings, schema defaults). */
  readonly config: {
    /**
     * Read a configuration value for this extension.
     *
     * Precedence: env var > SQLite persisted value > schema default > caller default.
     *
     * The raw string is auto-coerced: `"true"`/`"false"` -> boolean,
     * numeric strings -> number, JSON-shaped strings -> parsed object/array.
     * Everything else is returned as-is (string).
     *
     * @typeParam T - Expected return type (narrows the union for convenience).
     * @param key - The configuration key (UPPER_SNAKE_CASE).
     * @param defaultValue - Returned when no source provides a value.
     * @returns The resolved value, or `undefined`.
     */
    get<T extends ConfigValue = ConfigValue>(key: string, defaultValue: T): T;
    get(key: string): ConfigValue | undefined;
  };

  // -------------------------------------------------------------------------
  // Secrets
  // -------------------------------------------------------------------------

  /** Encrypted secrets management with scoped ACL and audit logging. */
  readonly secrets: {
    /**
     * Retrieve a secret value. Access is controlled by the secrets ACL and
     * all access attempts are audited. The consumer identity is automatically
     * set to this extension's name.
     *
     * @param key - The secret key name
     * @returns The decrypted value, or null if access is denied or key doesn't exist
     */
    get(key: string): Promise<string | null>;

    /**
     * Store a secret value (encrypted). Optionally configure which consumers
     * may access it. The consumer identity is automatically set to this extension.
     *
     * @param key - The secret key name
     * @param value - The plaintext value to encrypt and store
     * @param opts - Optional ACL configuration for the new secret
     */
    set(key: string, value: string, opts?: SetSecretOptions): Promise<void>;

    /**
     * Delete one of this extension's secrets. The deletion is audited.
     *
     * @param key - The secret key name
     * @returns True when the secret existed and was deleted
     * @throws {Error} When the vault is not configured
     */
    delete(key: string): Promise<boolean>;

    /**
     * List the keys of this extension's secrets (values are not decrypted).
     *
     * @returns Secret keys, sorted (empty when the vault is not configured)
     */
    keys(): Promise<string[]>;
  };

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  /**
   * The shared session store for managing conversation sessions and messages.
   * Provides CRUD operations for sessions and their messages.
   */
  readonly sessions: SessionStorePort;

  // -------------------------------------------------------------------------
  // Skills
  // -------------------------------------------------------------------------

  /** Skill introspection - resolve skill entries for building shell contexts. */
  readonly skills: {
    /**
     * Resolve a skill name to its entry (directory path, frontmatter, etc.).
     *
     * @param name - The skill name to look up
     * @returns The skill entry, or undefined if not found
     */
    resolve(name: string): SkillEntry | undefined;

    /**
     * Returns the names of all skills whose owning extension is enabled.
     * The list is not sorted - callers should sort if needed.
     */
    names(): string[];

    /**
     * Trigger a full re-discovery and re-loading of all skills from extension
     * directories. Use after writing new skill files at runtime (e.g., generated
     * MCP skills).
     */
    rescan(): Promise<void>;
  };

  // -------------------------------------------------------------------------
  // Agent
  // -------------------------------------------------------------------------

  /** Agent execution - run sub-agents and enqueue agent jobs. */
  readonly agent: {
    /**
     * Run a sub-agent to completion.
     * The core owns model selection, API key injection, and shell creation.
     * Messages are loaded from the session (via `opts.sessionId`).
     * Callers must append the user message to the session before invoking.
     *
     * @param job - The queue job (used for logging)
     * @param opts - Agent configuration (system prompt, tools, skills, sessionId, etc.)
     * @returns The agent's response
     */
    run(job: QueueJob<unknown>, opts: RunAgentOptions): Promise<AgentProcessorResult>;

    /**
     * Submit a job to the core Agents queue.
     *
     * @param name - Job name/label
     * @param data - Job payload (context, sessionId, optional model intent hint)
     * @returns The created job ID
     */
    enqueue(
      name: string,
      data: { context?: AgentEventContext; sessionId: string; intent?: ModelIntent },
    ): Promise<string>;
  };

  // -------------------------------------------------------------------------
  // Messaging
  // -------------------------------------------------------------------------

  /** WebSocket broadcasting. */
  readonly messaging: {
    /** Broadcast a WebSocket message to all connected frontend clients. */
    broadcast(message: WebSocketMessage): void;
  };

  // -------------------------------------------------------------------------
  // UI
  // -------------------------------------------------------------------------

  /** Server-to-page communication for the extension's UI pages (`manifest.ui.pages`). */
  readonly ui: {
    /**
     * Sends an event to this extension's open UI pages, which receive it via
     * `palim.onEvent()`. Delivered to every connected client, so the payload
     * must not contain secrets or per-user data.
     *
     * @param event - Event name chosen by the extension (1-64 characters)
     * @param data - JSON-serializable payload
     * @throws {Error} If the event name is empty or longer than 64 characters
     */
    emit(event: string, data?: unknown): void;
  };

  // -------------------------------------------------------------------------
  // URLs
  // -------------------------------------------------------------------------

  /** Pre-computed URL references for this extension. */
  readonly urls: {
    /** Server origin (scheme + host + port, e.g. "http://localhost:3000"). */
    readonly origin: string;
    /** This extension's base URL including the route prefix (e.g. "http://localhost:3000/ext/invoice-scanner"). */
    readonly base: string;
    /**
     * Base URL users open the operator UI at, without a trailing slash: `WEB_PUBLIC_URL`
     * when set, otherwise {@link origin}. Use it for links in notifications; use
     * {@link origin} and {@link base} for server-side requests.
     */
    readonly public: string;
  };

  // -------------------------------------------------------------------------
  // Workflows
  // -------------------------------------------------------------------------

  /** Programmatic workflow dispatch (triggers named workflow runs without HTTP self-calls). */
  readonly workflows: {
    /**
     * Dispatch a named workflow run.
     *
     * Looks up the workflow definition by name, checks that it is approved
     * and its automatic starts are on, creates a run of the approved version
     * with the provided payload as trigger data, and broadcasts a `workflow_started` WebSocket event.
     *
     * @param name - The workflow definition name (matches the `name` field in the workflow JSON5)
     * @param payload - Optional trigger payload passed to the workflow as `{{trigger.*}}`
     * @returns The run ID and step job IDs
     * @throws {Error} If the workflow is not found ("Workflow not found: <name>")
     * @throws {Error} If no version is approved ("Workflow is not approved: <name>")
     * @throws {Error} If its automatic starts are off ("Automatic starts are off for workflow: <name>")
     * @throws {Error} If the workflows extension has not initialized yet ("Workflows extension not initialized")
     */
    dispatch(name: string, payload?: unknown): Promise<WorkflowDispatchResult>;

    /**
     * List the names of all currently loaded workflow definitions.
     *
     * Reflects the in-memory workflow store, so it stays current across
     * hot-reloads. Returns an empty array if the workflows extension has not
     * initialized yet. The list is not sorted - callers should sort if needed.
     *
     * @returns The names of all loaded workflow definitions
     */
    names(): string[];
  };

  // -------------------------------------------------------------------------
  // Database
  // -------------------------------------------------------------------------

  /**
   * The shared Drizzle database instance.
   * Extensions define their own table schemas (prefixed with `ext_{extensionName}_`)
   * and query them using this instance.
   */
  readonly db: BunSQLiteDatabase<Record<string, unknown>>;

  // -------------------------------------------------------------------------
  // Fetch
  // -------------------------------------------------------------------------

  /**
   * Authenticated fetch wrapper for internal API calls.
   * Automatically injects the `Authorization` header for requests targeting
   * the local server origin. Requests to external URLs pass through unmodified.
   *
   * Use this instead of the global `fetch()` when calling sibling extension
   * routes or other internal endpoints.
   */
  readonly fetch: typeof globalThis.fetch;

  // -------------------------------------------------------------------------
  // State
  // -------------------------------------------------------------------------

  /**
   * Check whether this extension is currently enabled.
   *
   * @returns `true` if the extension is enabled (or has no explicit setting)
   */
  isEnabled(): boolean;
  /**
   * Check whether another extension is currently enabled.
   *
   * @param extensionName - The name of the extension to query
   * @returns `true` if the target extension is enabled (or has no explicit setting)
   */
  isEnabled(extensionName: string): boolean;

  // -------------------------------------------------------------------------
  // Step types (workflow integration)
  // -------------------------------------------------------------------------

  /** Custom workflow step type registration and lookup. */
  readonly stepTypes: {
    /**
     * Register a custom workflow step type handler.
     * Step type names must be globally unique across all extensions.
     *
     * @param type - The step type identifier (e.g. "excel")
     * @param handler - The handler implementing validation and execution logic
     * @throws If the type name is already registered
     */
    register(type: string, handler: StepTypeHandler): void;

    /**
     * Look up a registered custom step type handler by type name.
     * Returns `undefined` if no handler is registered.
     *
     * @param type - The step type identifier to look up
     */
    get(type: string): StepTypeHandler | undefined;

    /**
     * List read-only serialized metadata for every custom workflow step type
     * registered by ANY active extension (not just this one).
     *
     * Returns plain, serializable {@link StepTypeInfo} objects with
     * `configSchema`/`outputSchema` already converted to JSON Schema. The live
     * {@link StepTypeHandler} (and its `execute` function) is never exposed, so
     * this is safe read-only introspection - use it to build documentation,
     * validation, or discovery features over the available step types.
     *
     * Does NOT include the engine's built-in control-flow/agent step types
     * (`agent`, `if`, `case`, `iterator`, `aggregator`, `waitFor`, `emit`),
     * which are not registered through the step-type registry.
     *
     * @returns Serialized metadata for all registered step types
     */
    list(): StepTypeInfo[];
  };

  // -------------------------------------------------------------------------
  // Trigger types (workflow integration)
  // -------------------------------------------------------------------------

  /** Workflow trigger types: register your own, start the workflows that use them. */
  readonly triggerTypes: {
    /**
     * Register a workflow trigger type. Names must be globally unique and must
     * not collide with the built-in types (`manual`, `webhook`, `schedule`,
     * `filewatcher`, `portal`). The registration is removed when the extension
     * is disabled; workflows using the type then never start until it returns.
     *
     * @param type - The trigger type identifier (lowercase letters, digits, dashes; e.g. "extension-update")
     * @param definition - Label, payload schema, docs, and optional refs
     * @throws If the name is invalid, built-in, or already registered
     */
    register(type: string, definition: TriggerTypeDefinition): void;

    /**
     * Look up a registered trigger type by name (any extension's).
     *
     * @param type - The trigger type identifier
     * @returns The definition, or `undefined` if none is registered
     */
    get(type: string): TriggerTypeDefinition | undefined;

    /**
     * List serialized metadata for every trigger type registered by an active
     * extension. Does not include the built-in trigger types.
     *
     * @returns Plain {@link TriggerTypeInfo} objects (payload schemas as JSON Schema)
     */
    list(): TriggerTypeInfo[];

    /**
     * Start every workflow whose trigger is this type (and, for types with
     * `refs`, whose `trigger.ref` equals `options.ref`), if it is approved and
     * its automatic starts are on. Each
     * workflow gets `payload` as `{{trigger.payload}}`. A workflow that fails
     * to start is logged and skipped.
     *
     * @param type - A trigger type registered by THIS extension
     * @param payload - The trigger payload (should match the registered `outputSchema`)
     * @param options - Ref to match and run attribution
     * @returns The started runs (empty when no workflow uses the trigger)
     * @throws If the type is not registered by this extension, a ref type is fired without `ref`, or the workflows extension is not running
     */
    fire(type: string, payload: unknown, options?: TriggerFireOptions): Promise<WorkflowDispatchResult[]>;
  };

  // -------------------------------------------------------------------------
  // Chat cards
  // -------------------------------------------------------------------------

  /**
   * Chat card types for the sandbox program `present` (see "Chat cards" in
   * docs-site/src/content/docs/developers/extensions/). The card is rendered by the component the
   * manifest declares in `ui.presenters`; without one the chat shows the
   * summary.
   */
  readonly present: {
    /**
     * Register a chat card type. Its full name is `<extension>:<name>`
     * (e.g. `datatables:table`), which the agent passes to `present`. The
     * registration is removed when the extension is disabled.
     *
     * @param name - The type name within the extension (lowercase letters, digits, dashes; e.g. "table")
     * @param definition - Description, ref hint, optional proposal schema, validation, and summary
     * @returns The full card type
     * @throws If the name is invalid or the type is already registered
     */
    register(name: string, definition: PresentTypeDefinition): string;
  };

  // -------------------------------------------------------------------------
  // Connections
  // -------------------------------------------------------------------------

  /** Connection types: register your own, list all available ones. */
  readonly connectionTypes: {
    /**
     * Register a connection type. Names must be globally unique and must not
     * reuse a core type (`http`). The registration is removed when the
     * extension is disabled; its connections are kept but cannot be used or
     * tested until the type returns.
     *
     * @param type - The type identifier (lowercase letters, digits, dashes; e.g. "telegram-bot")
     * @param definition - Label, capabilities, fields, sign-in methods, and optional test
     * @throws If the name or definition is invalid, the name is a core type, or already registered
     */
    register(type: string, definition: ConnectionTypeDefinition): void;

    /**
     * List every available connection type (core and active extensions).
     *
     * @returns Plain {@link ConnectionTypeInfo} objects (fields as JSON Schema)
     */
    list(): ConnectionTypeInfo[];
  };

  /**
   * The connections an operator set up on the connections page. Listing shows
   * no secret values; `resolve()` hands out the access data to an allowed
   * consumer.
   */
  readonly connections: {
    /**
     * List all connections, without secret values.
     *
     * @returns The connections (empty when connections are not available)
     */
    list(): ConnectionInfo[];

    /**
     * Look up one connection, without secret values.
     *
     * @param name - Connection name
     * @returns The connection, or null when there is none
     */
    get(name: string): ConnectionInfo | null;

    /**
     * Hand out a connection's access data with its secrets decrypted. The
     * consumer must be allowed by the connection's consumers; every secret read
     * is audited.
     *
     * @param name - Connection name
     * @param options - The consumer identity (e.g. `workflow:<name>`)
     * @returns The resolved connection
     * @throws If there is no such connection, its type is not available, the consumer is not allowed, or the vault is off
     */
    resolve(name: string, options: ConnectionResolveOptions): Promise<ResolvedConnection>;

    /**
     * Report what of this extension uses connections, so the connections page
     * shows it under "Used by" and deleting a used connection asks first.
     * One provider per extension; a second call replaces the first. It is
     * removed when the extension is disabled.
     *
     * @param provider - Returns the items that use the named connection (empty when none)
     */
    registerUsageProvider(provider: ConnectionUsageProvider): void;
  };

  // -------------------------------------------------------------------------
  // Dynamic items (settings UI)
  // -------------------------------------------------------------------------

  /** Dynamic item providers for settings schema enrichment. */
  readonly dynamicItems: {
    /**
     * Register a named dynamic item provider.
     *
     * When an extension's settings schema declares `dynamicItems: "<name>"` on an
     * array property, the named provider is invoked at request time to populate
     * `availableItems` dynamically.
     *
     * @param name - Unique provider name referenced by `dynamicItems` in schemas
     * @param fn - Function that returns the current available items
     */
    register(name: string, fn: () => string[]): void;

    /**
     * Register a named dynamic default provider.
     *
     * When a settings schema property declares `dynamicDefault: "<name>"`, the
     * named provider is invoked at request time and its return value replaces
     * the property's `default`. Use this to surface a runtime-discovered value
     * (e.g. an auto-detected binary path) as the field's default while keeping
     * the field editable. Returning an empty string leaves the static default
     * untouched.
     *
     * @param name - Unique provider name referenced by `dynamicDefault` in schemas
     * @param fn - Function that returns the current default value
     */
    registerDefault(name: string, fn: () => string): void;

    /**
     * Signal that the values returned by this extension's providers changed.
     *
     * Enriched schemas are resolved when the frontend fetches the extension
     * list, so options a client already loaded go stale when the underlying
     * data changes. Call this after such a change (e.g. an item was created or
     * deleted) to make connected clients refetch. Not needed for changes that
     * leave the provider results unchanged.
     */
    invalidate(): void;
  };

  // -------------------------------------------------------------------------
  // Status (settings UI)
  // -------------------------------------------------------------------------

  /** Runtime status shown to operators in the extension settings. */
  readonly status: {
    /**
     * Replace this extension's current warnings.
     *
     * Warnings describe a problem that needs operator attention while the
     * extension keeps running (e.g. a configured workflow was deleted). They
     * are listed in the extension settings and marked in the extension list.
     * Pass an empty array to clear them. Warnings are kept in memory only,
     * cleared when the extension is deactivated, and connected clients refresh
     * on every change. Blank entries are dropped and duplicates collapsed.
     *
     * @param warnings - Human-readable warning messages (English, like log output)
     */
    setWarnings(warnings: string[]): void;
  };

  // -------------------------------------------------------------------------
  // Internal (privileged, core extensions only)
  // -------------------------------------------------------------------------

  /**
   * Privileged capabilities. Handed to every extension (core, built-in, and
   * external alike), which all run in-process and are trusted; meant for
   * infrastructure code. Individual members are `undefined` when the backing
   * service is not configured.
   */
  readonly internal?: {
    /** Secrets resolution with custom consumer identity (e.g. for workflow templates). */
    secrets: {
      /**
       * Resolve a secret by key across all scopes using a custom consumer identity.
       *
       * @param key - The secret key name to search for across all scopes
       * @param consumer - The consumer identity to use for ACL checks (e.g. "workflow:my-wf")
       * @returns The decrypted value, or null if access is denied or key doesn't exist
       */
      resolveAs(key: string, consumer: string): Promise<string | null>;
      /**
       * Report whether {@link resolveAs} would find a secret the consumer may read,
       * without decrypting it or writing an audit entry (used by the load-time validator).
       *
       * @param key - The secret key name to search for across all scopes
       * @param consumer - The consumer identity to use for ACL checks (e.g. "workflow:my-wf")
       * @returns True when the key exists and the consumer is allowed to read it
       */
      canResolveAs(key: string, consumer: string): boolean;
    };
    /** Global variable resolution for workflow templates (non-sensitive, no ACL). */
    variables: {
      /**
       * Resolve a global variable value for template substitution.
       *
       * @param key - The variable key to look up.
       * @returns The plaintext value, or null when the key does not exist.
       */
      resolve(key: string): string | null;
      /**
       * Report whether a global variable exists (used by the load-time validator).
       *
       * @param key - The variable key to look up.
       * @returns True when the key exists.
       */
      has(key: string): boolean;
    };
    /**
     * Human tasks (HITL), answered by users in the portal. Undefined when the
     * HITL service is not configured (e.g. in tests). A registered source
     * handler or channel must be removed with the returned function in
     * `shutdown()`.
     */
    hitl?: HitlApi;
    /**
     * The portal: workflow launchers, and messages to the people who started a
     * run there. Undefined when the portal is disabled
     * (`HITL_ENABLED` off) or in tests. The registration must be removed with
     * the returned function in `shutdown()`.
     */
    portal?: PortalApi;
    /**
     * Operator accounts: list them, mint a token to act as one, and keep a
     * referenced account from being deleted. Undefined when no user store is
     * configured (e.g. in tests). Owner counters must be removed with the
     * returned function in `shutdown()`.
     */
    identity?: IdentityApi;
    /**
     * Read-only view of the extensions loaded from the external extensions
     * directory, for tooling that installs or updates them there (loading and
     * unloading itself stays with the directory watcher).
     */
    extensions?: ExternalExtensionsApi;
  };
}

/** A loaded extension as reported by {@link ExternalExtensionsApi.list}. */
export interface LoadedExtensionStatus {
  /** Manifest name. */
  name: string;
  /** Manifest version. */
  version: string;
  /** Where the extension comes from. */
  source: "core" | "builtin" | "external";
  /** Absolute path of the extension directory (null when unknown). */
  dir: string | null;
  /** Lifecycle state. */
  state: "active" | "suspended";
  /** Whether the operator enabled it (disabled extensions stay suspended after a restart). */
  enabled: boolean;
  /** Error from the last failed activation, or null. */
  error: string | null;
}

/** Privileged view of the extension registry for managing external extensions. */
export interface ExternalExtensionsApi {
  /** Absolute path of the external extensions directory. */
  readonly externalDir: string;
  /**
   * Lists every loaded extension.
   *
   * @returns One status entry per loaded extension
   */
  list(): LoadedExtensionStatus[];
  /**
   * Returns why the extension in a directory last failed to load (import,
   * validation, dependencies), or null when its last load attempt succeeded
   * or none was made.
   *
   * @param dir - Absolute path of the extension directory
   * @returns The failure reason and its time (epoch ms), or null
   */
  lastLoadFailure(dir: string): { reason: string; at: number } | null;
  /**
   * Asks the directory watcher to reconcile one folder of the external
   * directory with the registry (load it if present and not loaded, unload it
   * if gone, reload it if another tree was moved in) at once, without the
   * debounce of filesystem events. Use after moving extension folders:
   * back-to-back renames of the same path may not produce filesystem events.
   * Resolves once the folder is reconciled (including activation), with what
   * the registry then holds for it. Without a watcher it reports the current
   * state at once.
   *
   * @param folder - Folder name below {@link externalDir}
   * @returns The folder's state after the reconciliation
   */
  sync(folder: string): Promise<ExternalFolderStatus>;
}

/**
 * What the registry holds for one folder of the external extensions
 * directory, as returned by {@link ExternalExtensionsApi.sync}.
 *
 * - `active`: an extension from this folder is loaded and running.
 * - `suspended`: loaded but not running (disabled by the operator, or its activation failed).
 * - `failed`: nothing is loaded, and a load attempt made during this sync failed.
 * - `unloaded`: nothing is loaded from this folder.
 */
export type ExternalFolderStatus =
  | { status: "active"; name: string; version: string }
  | { status: "suspended"; name: string; version: string; enabled: boolean; error: string | null }
  | { status: "failed"; error: string }
  | { status: "unloaded" };

// ---------------------------------------------------------------------------
// Extension
// ---------------------------------------------------------------------------

/** Contract every extension default-export must implement. */
export interface Extension {
  /** Extension metadata (name, version, dependencies). */
  manifest: ExtensionManifest;
  /** Called once during startup with a scoped context for registering capabilities. */
  initialize(context: ExtensionContext): Promise<void>;
  /** Called during shutdown - clean up resources (connections, timers, etc.). */
  shutdown(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Re-exported core and shared types for extension use
// ---------------------------------------------------------------------------

export type {
  ConnectionAuthModeDefinition,
  ConnectionCapabilityInput,
  ConnectionHttpAccess,
  ConnectionMailAccess,
  ConnectionOAuthAccess,
  ConnectionOAuthDiscoverContext,
  ConnectionOAuthDiscovery,
  ConnectionOAuthMode,
  ConnectionOAuthSettings,
  ConnectionTestOptions,
  ConnectionTestResult,
  HitlApi,
  HitlChange,
  HitlChannel,
  HitlCreateTaskInput,
  HitlNotification,
  HitlPeople,
  HitlPerson,
  HitlRecipient,
  HitlRole,
  HitlSourceHandler,
  HitlTaskRecord,
  IdentityApi,
  MailSecurity,
  MailServerAccess,
  PortalApi,
  PortalLauncherDef,
  PortalLauncherProvider,
  PresentCallContext,
  PresentTypeDefinition,
} from "./publicTypes";
export type {
  ConnectionInfo,
  ConnectionResolveOptions,
  ConnectionTypeDefinition,
  ConnectionTypeInfo,
  ConnectionUsageItem,
  JobProcessor,
  ManagedQueueOptions,
  ManagedQueuePort,
  QueueJob,
  QueueJobLogs,
  ResolvedConnection,
  SchedulerInfo,
  StepTypeCategory,
  StepTypeInfo,
  TriggerTypeInfo,
};

// ---------------------------------------------------------------------------
// Skill script context
// ---------------------------------------------------------------------------

/**
 * Context passed to a skill script's `registerSkill` function by the
 * extension registry. Provides pre-built URLs so scripts never need to
 * import host/port configuration directly.
 */
export interface SkillScriptContext {
  /** Fully-qualified base URL for this extension's routes (e.g. `http://localhost:3000/ext/introspection`). */
  baseUrl: string;
  /** Server origin without a trailing slash (e.g. `http://localhost:3000`). */
  serverUrl: string;
  /** Absolute path to the extensions directory. */
  extensionsDir: string;
  /**
   * Authenticated fetch wrapper. Automatically injects the `Authorization`
   * header for requests targeting the local server origin. Use this instead
   * of the global `fetch()` for internal API calls.
   *
   * Requests to external URLs pass through without modification.
   */
  fetch: typeof globalThis.fetch;
  /**
   * Registers a shell program in the sandbox so the agent can invoke it by name.
   * Provided by the loader - scripts should use this instead of importing from the SDK.
   *
   * @param name - Program name (bare name or absolute path)
   * @param callback - The program handler
   * @param skillName - The skill this program belongs to
   */
  registerProgram: (
    name: string,
    callback: (args: string[], ctx: CommandContext) => Promise<ExecResult>,
    skillName: string,
  ) => void;
}
