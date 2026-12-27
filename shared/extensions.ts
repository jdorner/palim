/**
 * Extension metadata and UI contribution types shared between backend and frontend.
 *
 * @module
 */

/** A navigation entry declared by an extension for sidebar rendering. */
export interface NavigationEntry {
  /** Display text in sidebar (1-50 characters). */
  label: string;
  /** Route path for navigation (starts with /, max 128 characters). */
  route: string;
  /** Icon component identifier (1-64 characters). */
  icon: string;
  /**
   * Display position (ascending integer, 0-999). The built-in Job Queues entry
   * sits at 100: lower values render above it, 100 and higher below.
   */
  order: number;
  /** Optional badge data source key. */
  badgeKey?: string;
  /** Optional Tailwind CSS class(es) for icon color. */
  iconColor?: string;
}

/**
 * A Svelte page contributed by an extension, rendered at `/ext-page/<extension>/<id>`.
 *
 * The page's sources are compiled by the backend when the extension activates;
 * `module` and `css` point at the compiled bundle (served from `/ext-ui/*`).
 */
export interface ExtensionUiPage {
  /** Page identifier, unique within the extension (lowercase, digits, dashes). */
  id: string;
  /** Page title shown in the page header. */
  title: string;
  /** URL of the compiled ES module; its default export mounts the page. Absent when the build failed. */
  module?: string;
  /** URL of the compiled stylesheet (Tailwind utilities used by the extension), if any. */
  css?: string;
  /** Build error message when the page could not be compiled. */
  error?: string;
}

/**
 * A chat card renderer contributed by an extension (`manifest.ui.presenters`).
 * It renders the body of cards of type `type`; like a page, it is compiled when
 * the extension activates.
 */
export interface ExtensionUiPresenter {
  /** The full card type, `<extension>:<name>` (e.g. `datatables:table`). */
  type: string;
  /** Header icon name from the icon registry, if declared. */
  icon?: string;
  /**
   * The card's "Open" link: a page of the extension, a sub-path with `{ref}`,
   * and the fields of the entry's `data` it carries as query parameters.
   */
  link?: { page: string; path?: string; query?: string[] };
  /** URL of the compiled ES module; its default export mounts the card body. Absent when the build failed. */
  module?: string;
  /** URL of the compiled stylesheet, if any. */
  css?: string;
  /** Build error message when the renderer could not be compiled. */
  error?: string;
}

/** UI contribution data from an extension manifest. */
export interface ExtensionUiContribution {
  /** Navigation entries to render in the sidebar. */
  navigation: NavigationEntry[];
  /** Svelte pages contributed by this extension. */
  pages?: ExtensionUiPage[];
  /** Chat card renderers contributed by this extension. */
  presenters?: ExtensionUiPresenter[];
  /** Custom workflow step types registered by this extension. */
  stepTypes?: StepTypeInfo[];
  /** Workflow trigger types registered by this extension. */
  triggerTypes?: TriggerTypeInfo[];
}

/**
 * Canonical set of icon identifiers that a custom workflow step type may use.
 *
 * This is the single source of truth for step icon names, shared between the
 * backend (extension step handlers) and the frontend icon registry
 * (`frontend/src/lib/ui/iconRegistry.ts`), which maps each name to a phosphor
 * component. Adding a name here requires adding the matching component to the
 * registry, or the frontend will fail to type-check.
 *
 * Each name corresponds to a `phosphor-svelte` icon component.
 */
export const STEP_ICON_NAMES = [
  "ArrowBendUpLeftIcon",
  "BracketsCurlyIcon",
  "BroadcastIcon",
  "ChatTextIcon",
  "ClockIcon",
  "DatabaseIcon",
  "EnvelopeIcon",
  "EyeIcon",
  "FileAudioIcon",
  "FileTextIcon",
  "FlagCheckeredIcon",
  "FlowArrowIcon",
  "GearIcon",
  "GithubLogoIcon",
  "GlobeIcon",
  "GoogleLogoIcon",
  "KeyIcon",
  "KnifeIcon",
  "LinkIcon",
  "PaperPlaneTiltIcon",
  "PlugIcon",
  "ProhibitIcon",
  "ReceiptIcon",
  "RepeatIcon",
  "RobotIcon",
  "SealQuestionIcon",
  "TableIcon",
  "TerminalWindowIcon",
  "TrayIcon",
  "UserCheckIcon",
  "WindowsLogoIcon",
] as const;

/**
 * A valid step icon identifier. A key into the frontend icon registry
 * (`frontend/src/lib/ui/iconRegistry.ts`).
 */
export type StepIconName = (typeof STEP_ICON_NAMES)[number];

/**
 * Declares that a step sets its result fields in the order of a config list:
 * item `i` of `config[list]` sets the result field named `item[name]`, so while
 * a template field inside item `i` is resolved, only the fields of the items
 * before it are set (e.g. `set-variables`: `{ list: "variables", name: "name" }`).
 */
export interface SelfReferenceOrder {
  /** Config key of the ordered list. */
  list: string;
  /** Key of the result field name within each list item. */
  name: string;
}

/**
 * The own result fields a step has already set when a template field is
 * resolved, per its {@link SelfReferenceOrder}.
 *
 * @param order - The step type's ordering declaration
 * @param config - The step config (holding `config[order.list]`)
 * @param fieldPath - Dotted path of the template field (e.g. `variables.2.value`)
 * @returns The names set by the list items before the field's item (empty for fields outside the list)
 */
export function resolvedSelfFields(
  order: SelfReferenceOrder,
  config: Record<string, unknown>,
  fieldPath: string,
): string[] {
  const prefix = `${order.list}.`;
  if (!fieldPath.startsWith(prefix)) return [];
  const index = Number(fieldPath.slice(prefix.length).split(".")[0]);
  const items = config[order.list];
  if (!Number.isInteger(index) || !Array.isArray(items)) return [];
  return items.slice(0, index).flatMap((item) => {
    const name = (item as Record<string, unknown> | null)?.[order.name];
    return typeof name === "string" && name !== "" ? [name] : [];
  });
}

/**
 * Metadata about a registered custom workflow step type.
 * Surfaced to the frontend for workflow editor UI rendering.
 */
export interface StepTypeInfo {
  /** The step type identifier (e.g. "excel"). */
  type: string;
  /** Human-readable label (e.g. "Excel Writer"). */
  label: string;
  /** Optional explanation of what the step does (shown in the editor's step picker). */
  description?: string;
  /**
   * Optional Markdown usage reference for workflow authors: examples, field
   * semantics, and behavior. Shown by the sandbox `workflow step-types <type>`
   * command; not translated.
   */
  docs?: string;
  /**
   * Optional icon identifier. A key into the frontend icon registry
   * (`frontend/src/lib/ui/iconRegistry.ts`), e.g. `"TableIcon"`, not an emoji.
   */
  icon?: StepIconName;
  /** Name of the extension that registered this step type. */
  extensionName: string;
  /**
   * When true, this step type is a terminal node (e.g. fail) that never
   * produces a successor in the workflow graph.
   */
  terminal?: boolean;
  /**
   * When true, the step may reference its own result (values set earlier in the
   * same execution, or the previous pass's value inside an iterator body). See
   * `StepTypeHandler.selfReference`.
   */
  selfReference?: boolean;
  /**
   * For `selfReference` step types that set their result fields one by one, in
   * the order of a config list. See `StepTypeHandler.selfReferenceOrder`.
   */
  selfReferenceOrder?: SelfReferenceOrder;
  /** JSON Schema describing the step's configuration fields (derived from the handler's TypeBox schema). */
  configSchema?: Record<string, unknown>;
  /**
   * JSON Schema describing the step's result (its output shape), when the
   * handler declares one. Distinct from `configSchema`, which describes the
   * step's input configuration fields. Undefined when the handler does not
   * declare an output schema.
   */
  outputSchema?: Record<string, unknown>;
  /**
   * Optional palette category hint for the workflow editor's "Add Step" menu.
   *
   * UI-only grouping; does not affect engine execution semantics. When set to
   * `"control-flow"`, the editor lists this step type under the "Control Flow"
   * section. When omitted, the step type appears in the default action group.
   */
  category?: StepTypeCategory;
}

/**
 * Metadata about a workflow trigger type registered by an extension
 * (`ctx.triggerTypes.register`). Surfaced to the workflow editor's trigger
 * panel and to the sandbox `workflow trigger-types` command.
 */
export interface TriggerTypeInfo {
  /** The trigger type identifier, used as `trigger.type` (e.g. "extension-update"). */
  type: string;
  /** Human-readable label (e.g. "Extension update"). */
  label: string;
  /** Optional explanation of when the trigger fires (shown in the editor's trigger panel). */
  description?: string;
  /**
   * Optional Markdown usage reference for workflow authors: when the trigger
   * fires and what its payload holds. Shown by the sandbox
   * `workflow trigger-types <type>` command; not translated.
   */
  docs?: string;
  /** Optional icon identifier, a key into the frontend icon registry (like {@link StepTypeInfo.icon}). */
  icon?: StepIconName;
  /** Name of the extension that registered this trigger type. */
  extensionName: string;
  /**
   * Whether workflows of this type must pick a `trigger.ref` (one of the refs
   * the extension lists). When false, `trigger.ref` is not allowed and every
   * workflow with this trigger type starts when it fires.
   */
  hasRefs: boolean;
  /** JSON Schema of `trigger.payload` (derived from the registered TypeBox schema), when declared. */
  outputSchema?: Record<string, unknown>;
}

/**
 * Palette category hint for a custom workflow step type. A UI-only grouping
 * used by the editor's "Add Step" menu; it has no effect on engine execution.
 *
 * - `"action"` - default group (work-producing steps like http-request)
 * - `"control-flow"` - grouped with if/case/waitFor/emit in the editor
 */
export type StepTypeCategory = "action" | "control-flow";

/** A single secret schema entry declared in an extension manifest. */
export interface SecretSchemaEntry {
  /** Secret key name (e.g. "API_KEY"). */
  key: string;
  /** Human-readable description of the secret's purpose. */
  description: string;
  /** Whether the secret is required for the extension to function. */
  required: boolean;
  /** Optional grouping label for related secrets. */
  group?: string;
}

/** Metadata for a loaded extension, including its enabled/disabled state. */
export interface ExtensionInfo {
  /** Extension manifest name. */
  name: string;
  /** Extension version string. */
  version: string;
  /** Human-readable description of what the extension does. */
  description: string;
  /** Whether the extension is enabled (visible to the agent). */
  enabled: boolean;
  /** Whether this is a core, built-in, or externally installed extension. */
  source: "core" | "builtin" | "external";
  /** When true, the extension is core infrastructure and cannot be disabled. */
  core: boolean;
  /** Why the extension is deprecated and what to use instead, or null when it is not. */
  deprecated: string | null;
  /** Number of agent tools registered by this extension. */
  toolCount: number;
  /** Number of HTTP routes registered by this extension. */
  routeCount: number;
  /** Number of job queues created by this extension. */
  queueCount: number;
  /** Number of skills provided by this extension. */
  skillCount: number;
  /** JSON Schema object describing configurable settings, or null if the extension has no settings. */
  settingsSchema: Record<string, unknown> | null;
  /** Declared secrets schema entries, or null if the extension has no secrets schema. */
  secretsSchema: SecretSchemaEntry[] | null;
  /** Error message from the last failed initialization attempt, or null if healthy. */
  error: string | null;
  /** Runtime warnings the active extension reported via `ctx.status.setWarnings()` (empty when none). */
  warnings: string[];
  /** UI contributions declared in the manifest, or null if none declared. */
  ui: ExtensionUiContribution | null;
}

/** WebSocket event broadcast when an extension is loaded, unloaded, activated, or deactivated at runtime. */
export interface ExtensionLifecycleEvent {
  type: "extension_lifecycle";
  /**
   * The lifecycle action that occurred (`ui_updated`: the extension's UI pages
   * were rebuilt; `locales_updated`: its translation catalogs were reloaded).
   */
  action: "loaded" | "unloaded" | "activated" | "deactivated" | "ui_updated" | "locales_updated";
  /** Extension manifest name. */
  name: string;
  /** Extension version string. */
  version: string;
}

/**
 * WebSocket event broadcast when the data behind an extension's dynamic schema
 * providers (`dynamicItems`/`dynamicDefault`) or the connections behind
 * connection fields changed, e.g. a data table was created or deleted. Clients refetch the extension list so settings forms and
 * workflow step-type dropdowns show the current options.
 */
export interface ExtensionSchemasChangedEvent {
  type: "extension_schemas_changed";
  /** Extension manifest name, or `connections` when a connection changed (step-type connection fields). */
  name: string;
}

/**
 * Converts an UPPER_SNAKE_CASE settings key (e.g. `MAX_PAYLOAD_SIZE`) to the
 * camelCase name of its settings schema property (e.g. `maxPayloadSize`).
 *
 * @param key - The UPPER_SNAKE_CASE key an extension passes to `ctx.config.get`
 * @returns The camelCase property name
 */
export function envKeyToCamelCase(key: string): string {
  return key.toLowerCase().replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/**
 * Converts a camelCase settings property name (e.g. `maxPayloadSize`) to the
 * UPPER_SNAKE_CASE key its environment variable uses (e.g. `MAX_PAYLOAD_SIZE`).
 * The inverse of {@link envKeyToCamelCase} for names whose capitals each start
 * a word; check with {@link envKeyToCamelCase} that a name round-trips.
 *
 * @param name - The camelCase property name
 * @returns The UPPER_SNAKE_CASE key
 */
export function camelCaseToEnvKey(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();
}

/**
 * The environment variable that overrides an extension setting:
 * `EXT_<EXTENSION>_<KEY>`, the extension name upper-cased with `-` as `_`.
 *
 * @param extension - Extension name, e.g. `error-workflow`
 * @param key - The UPPER_SNAKE_CASE key, e.g. `MONITORED_QUEUES`
 * @returns E.g. `EXT_ERROR_WORKFLOW_MONITORED_QUEUES`
 */
export function settingEnvVar(extension: string, key: string): string {
  return `EXT_${extension.toUpperCase().replace(/-/g, "_")}_${key}`;
}
