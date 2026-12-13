<script lang="ts">
import { authFetch } from "$lib/auth";
import InfoTip from "$lib/components/InfoTip.svelte";
import MultiSelect from "$lib/components/MultiSelect.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { Select, SelectContent, SelectItem, SelectTrigger } from "$lib/components/ui/select";
import { Textarea } from "$lib/components/ui/textarea";
/**
 * Detail panel for the workflow trigger node: shows the trigger type/ref in
 * view mode, and type/ref pickers when editing.
 */
import { extensions } from "$lib/extensions/extensionStore";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { visualForStepType } from "$lib/workflows/graph/nodeVisuals";
import { triggerRefHref } from "$lib/workflows/triggerRefLinks";
import {
  extensionTriggerType,
  triggerRefMode,
  triggerTypeLabel,
  triggerTypeOptions,
} from "$lib/workflows/triggerTypes";
import type { WorkflowTrigger } from "$lib/workflows/workflowDetail";
import type { TriggerRefs } from "$lib/workflows/workflowEditorMeta";
import type { DraftTrigger } from "$lib/workflows/workflowValidation";
import { PORTAL_UPLOAD_DEFAULT_MB, PORTAL_UPLOAD_MAX_MB } from "$shared/portal";
import type { OutputSchema, PortalTriggerConfig } from "$shared/workflows";
import ExpandButton from "../../forms/ExpandButton.svelte";
import ExpandedTextEditor from "../../forms/ExpandedTextEditor.svelte";
import WebhookEndpoint from "../../triggers/WebhookEndpoint.svelte";
import FieldListEditor from "./FieldListEditor.svelte";
import OutputSchemaEditor from "./OutputSchemaEditor.svelte";
import StepPanelHeader from "./StepPanelHeader.svelte";

interface Props {
  /** The saved trigger, shown in view mode. */
  trigger: WorkflowTrigger;
  /** Saved workflow name (for inferring the payload schema from past runs). */
  workflowName?: string;
  /** The draft trigger when editing; null in view mode. */
  draftTrigger: DraftTrigger | null;
  /** Validation errors map (reads `trigger.type` / `trigger.ref` / `trigger.portal.fields`). */
  validationErrors: Map<string, string>;
  /** The account portal-started runs execute as (null when unbound). */
  portalRunAs?: { username: string; usable: boolean } | null;
  /** Available refs per trigger type. */
  availableTriggerRefs: TriggerRefs;
  /** Whether the ref options are still loading. */
  metaLoading: boolean;
  /** The trigger type's own payload schema (JSON Schema), shown when no schema is hand-authored. */
  builtinOutputSchema?: OutputSchema | null;
  /** Close the panel. */
  onclose: () => void;
  /** Replace the draft trigger. */
  onTriggerChange: (trigger: DraftTrigger) => void;
  /** Replace the validation errors. */
  onValidationErrorsChange: (errors: Map<string, string>) => void;
}

let {
  trigger,
  workflowName,
  draftTrigger,
  validationErrors,
  portalRunAs = null,
  availableTriggerRefs,
  metaLoading,
  builtinOutputSchema = null,
  onclose,
  onTriggerChange,
  onValidationErrorsChange,
}: Props = $props();

/** Whether the portal description is open in the large editor dialog. */
let descriptionExpanded = $state(false);

/** Selectable workflow trigger types: the built-in ones and those enabled extensions register. */
const triggerTypes = $derived(triggerTypeOptions($extensions));

/** The trigger type shown in the panel (the draft's while editing). */
const shownType = $derived(draftTrigger?.type ?? trigger.type);
/** The extension trigger type shown, if it is one. */
const shownExtensionType = $derived(extensionTriggerType(shownType, $extensions));
/** How the shown trigger type takes a ref (`unknown`: no enabled extension registers it). */
const shownRefMode = $derived(triggerRefMode(shownType, $extensions));

/** Accept presets for portal uploads (value "" = any file). */
const ACCEPT_PRESETS = [
  { value: "image/*", labelKey: "triggerPanel.portalAcceptImages" },
  { value: "image/*,application/pdf", labelKey: "triggerPanel.portalAcceptImagesPdf" },
  { value: "", labelKey: "triggerPanel.portalAcceptAny" },
] as const;
const CUSTOM_ACCEPT = "__custom__";

/** Role names offered as suggestions (only readable with user management; free entry otherwise). */
let roleNames = $state<string[]>([]);
$effect(() => {
  if (draftTrigger?.type !== "portal" || !identity.can("manage", "User") || roleNames.length > 0) return;
  void authFetch("/api/roles")
    .then((res) => (res.ok ? (res.json() as Promise<{ name: string }[]>) : []))
    .then((roles) => {
      roleNames = roles.map((r) => r.name).filter((n) => n !== "system");
    })
    .catch(() => {});
});

const portalConfig = $derived<PortalTriggerConfig>(draftTrigger?.portal ?? {});

/** Whether the custom accept input is shown (set when picked, or when the value matches no preset). */
let customAccept = $state(false);
const acceptChoice = $derived(
  customAccept || !ACCEPT_PRESETS.some((p) => p.value === (portalConfig.accept ?? ""))
    ? CUSTOM_ACCEPT
    : (portalConfig.accept ?? ""),
);

/**
 * Applies a change to the portal configuration, dropping empty values.
 *
 * @param patch - The changed properties (undefined removes one)
 * @param extra - Other draft trigger changes (e.g. the fields error)
 */
function updatePortal(patch: Partial<PortalTriggerConfig>, extra: Partial<DraftTrigger> = {}) {
  if (!draftTrigger) return;
  const next: Record<string, unknown> = { ...portalConfig, ...patch };
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) delete next[key];
  }
  const { portalFieldsError: _err, ...rest } = draftTrigger;
  onTriggerChange({ ...rest, ...extra, portal: next as PortalTriggerConfig });
}
</script>

<!--
  Renders a trigger's icon tile (colored by category) followed by its type text.
  The icon is resolved by trigger subtype (built-in types, or the icon an
  extension registered) via visualForStepType, matching the graph trigger node.
-->
{#snippet triggerChip(triggerType: string)}
  {@const v = visualForStepType("trigger", {
    triggerType,
    iconId: extensionTriggerType(triggerType, $extensions)?.icon,
  })}
  <span class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-white {v.tileClass}">
    <v.icon size={11} weight="bold" aria-hidden="true" />
  </span>
  {triggerTypeLabel(triggerType, $extensions)}
{/snippet}

<!-- The receive URL of the webhook the trigger listens on, to copy into the sender. -->
{#snippet webhookEndpoint(slug: string)}
  <div class="flex min-w-0 items-center gap-1.5">
    <span class="shrink-0 text-xs font-medium text-muted-foreground">{t("webhooks.endpoint")}</span>
    <WebhookEndpoint {slug} />
  </div>
{/snippet}

{#snippet triggerTypeInfo()}
  {#if shownExtensionType?.description}
    <p class="text-xs text-muted-foreground" data-field="type">{shownExtensionType.description}</p>
  {:else if shownRefMode === "unknown"}
    <p class="text-xs text-destructive" data-field="type">{t("triggerPanel.unknownType", { type: shownType })}</p>
  {/if}
{/snippet}

{#snippet runAsInfo(editing: boolean)}
  <div class="flex flex-col gap-0.5" data-field="runAs">
    <span class="text-xs font-medium text-muted-foreground">{t("triggerPanel.portalRunAs")}</span>
    {#if portalRunAs}
      <span class="text-xs {portalRunAs.usable ? "" : "text-destructive"}">
        {portalRunAs.usable
          ? portalRunAs.username
          : t("triggerPanel.portalRunAsUnusable", { username: portalRunAs.username })}
      </span>
      {#if editing}
        <span class="text-xs text-muted-foreground">{t("triggerPanel.portalRunAsRebind")}</span>
      {/if}
    {:else}
      <span class="text-xs text-muted-foreground">{t("triggerPanel.portalRunAsUnbound")}</span>
    {/if}
  </div>
{/snippet}

{#snippet portalEditor()}
  <p class="text-xs text-muted-foreground">{t("triggerPanel.portalHint")}</p>
  <div class="flex flex-col gap-1">
    <label for="portal-title" class="text-xs font-medium text-muted-foreground">{t("triggerPanel.portalTitle")}</label>
    <Input
      id="portal-title"
      maxlength={200}
      placeholder={t("triggerPanel.portalTitlePlaceholder")}
      value={portalConfig.title ?? ""}
      oninput={(e) => updatePortal({ title: (e.target as HTMLInputElement).value })}
      size="sm"
    />
  </div>
  <div class="flex flex-col gap-1">
    <div class="flex items-center justify-between">
      <label for="portal-description" class="text-xs font-medium text-muted-foreground"
        >{t("triggerPanel.portalDescription")}</label
      >
      <ExpandButton label={t("triggerPanel.portalDescription")} onclick={() => (descriptionExpanded = true)} />
    </div>
    <Textarea
      id="portal-description"
      rows={2}
      maxlength={2000}
      placeholder={t("triggerPanel.portalDescriptionPlaceholder")}
      value={portalConfig.description ?? ""}
      oninput={(e) => updatePortal({ description: (e.target as HTMLTextAreaElement).value })}
      size="sm"
    />
    {#if descriptionExpanded}
      <ExpandedTextEditor
        title={t("triggerPanel.portalDescription")}
        value={portalConfig.description ?? ""}
        oninput={(v) => updatePortal({ description: v })}
        onClose={() => (descriptionExpanded = false)}
        maxlength={2000}
        placeholder={t("triggerPanel.portalDescriptionPlaceholder")}
      />
    {/if}
  </div>
  <div class="flex flex-col gap-1">
    <label for="portal-accept" class="text-xs font-medium text-muted-foreground"
      >{t("triggerPanel.portalAccept")}</label
    >
    <NativeSelect
      id="portal-accept"
      value={acceptChoice}
      onchange={(e) => {
        const value = (e.target as HTMLSelectElement).value;
        customAccept = value === CUSTOM_ACCEPT;
        if (!customAccept) updatePortal({ accept: value });
      }}
      size="sm"
    >
      {#each ACCEPT_PRESETS as preset (preset.value)}
        <option value={preset.value}>{t(preset.labelKey)}</option>
      {/each}
      <option value={CUSTOM_ACCEPT}>{t("triggerPanel.portalAcceptCustom")}</option>
    </NativeSelect>
    {#if acceptChoice === CUSTOM_ACCEPT}
      <Input
        aria-label={t("triggerPanel.portalAccept")}
        class="font-mono"
        placeholder="image/*,application/pdf,.csv"
        value={portalConfig.accept ?? ""}
        oninput={(e) => updatePortal({ accept: (e.target as HTMLInputElement).value })}
        size="sm"
      />
    {/if}
  </div>
  <div class="flex items-end gap-3">
    <label class="flex items-center gap-2 text-xs pb-1.5">
      <input
        type="checkbox"
        checked={portalConfig.fileRequired ?? true}
        onchange={(e) => {
          const checked = (e.target as HTMLInputElement).checked;
          updatePortal({ fileRequired: checked ? undefined : false });
        }}
      >
      {t("triggerPanel.portalFileRequired")}
    </label>
    <div class="flex flex-col gap-1 ml-auto w-28">
      <label for="portal-max-size" class="text-xs font-medium text-muted-foreground"
        >{t("triggerPanel.portalMaxSize")}</label
      >
      <Input
        id="portal-max-size"
        type="number"
        min="1"
        max={PORTAL_UPLOAD_MAX_MB}
        placeholder={String(PORTAL_UPLOAD_DEFAULT_MB)}
        value={portalConfig.maxSizeMb ?? ""}
        oninput={(e) => {
          const n = Number((e.target as HTMLInputElement).value);
          updatePortal({ maxSizeMb: n > 0 ? Math.min(n, PORTAL_UPLOAD_MAX_MB) : undefined });
        }}
        size="sm"
      />
    </div>
  </div>
  <div class="flex flex-col gap-1">
    <label for="portal-roles" class="text-xs font-medium text-muted-foreground">{t("triggerPanel.portalRoles")}</label>
    <MultiSelect
      id="portal-roles"
      size="xs"
      items={roleNames}
      selected={portalConfig.roles ?? []}
      allowCustom
      placeholder={t("triggerPanel.portalRolesPlaceholder")}
      onchange={(roles) => updatePortal({ roles })}
    />
  </div>
  <div class="flex flex-col gap-1">
    <span class="inline-flex items-center gap-1">
      <span id="portal-fields-label" class="text-xs font-medium text-muted-foreground"
        >{t("triggerPanel.portalFields")}</span
      >
      <InfoTip text={t("triggerPanel.portalFieldsHint")} />
    </span>
    <FieldListEditor
      id="portal-fields"
      labelledBy="portal-fields-label"
      mode="form"
      value={portalConfig.fields}
      jsonPlaceholder={'{ "type": "object", "properties": { "note": { "type": "string", "title": "Note" } } }'}
      onChange={(fields) => updatePortal({ fields })}
      onError={(error) => updatePortal({}, error ? { portalFieldsError: error } : {})}
    />
    {#if validationErrors.get("trigger.portal.fields") && !draftTrigger?.portalFieldsError}
      <span class="text-xs text-destructive">{validationErrors.get("trigger.portal.fields")}</span>
    {/if}
  </div>
  {@render runAsInfo(true)}
{/snippet}

{#snippet portalSummary()}
  {@const config = trigger.portal ?? {}}
  <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
    <dt class="text-muted-foreground">{t("triggerPanel.portalTitle")}</dt>
    <dd class="min-w-0 break-words">{config.title || workflowName}</dd>
    <dt class="text-muted-foreground">{t("triggerPanel.portalAccept")}</dt>
    <dd class="font-mono">{config.accept || t("triggerPanel.portalAcceptAny")}</dd>
    <dt class="text-muted-foreground">{t("triggerPanel.portalMaxSize")}</dt>
    <dd>{config.maxSizeMb ?? PORTAL_UPLOAD_DEFAULT_MB}</dd>
    <dt class="text-muted-foreground">{t("triggerPanel.portalRoles")}</dt>
    <dd>{config.roles?.length ? config.roles.join(", ") : t("triggerPanel.portalRolesPlaceholder")}</dd>
  </dl>
  {#if config.fields}
    <div class="flex flex-col gap-1">
      <span class="text-xs font-medium text-muted-foreground">{t("triggerPanel.portalFields")}</span>
      <FieldListEditor id="portal-fields-view" mode="form" value={config.fields} readonly />
    </div>
  {/if}
  {@render runAsInfo(false)}
{/snippet}

<div class="w-95 h-full flex flex-col">
  <StepPanelHeader type="trigger" triggerType={draftTrigger?.type ?? trigger.type} {onclose} />

  <div class="flex-1 overflow-y-auto min-h-0 p-4 flex flex-col gap-4">
    {#if draftTrigger}
      <!-- Unlike steps, the trigger type stays changeable while editing. -->
      <div class="flex flex-col gap-1" data-field="type">
        <label for="sidebar-trigger-type" class="text-xs font-medium text-muted-foreground"
          >{t("triggerPanel.type")}</label
        >
        <Select
          type="single"
          value={draftTrigger.type}
          onValueChange={(newType) => {
            if (!newType || !draftTrigger) return;
            const oldType = draftTrigger.type;
            const { portal, portalFieldsError: _err, ...rest } = draftTrigger;
            onTriggerChange({
              ...rest,
              type: newType,
              ref: triggerRefMode(newType, $extensions) === "none" || newType !== oldType ? "" : draftTrigger.ref,
              ...(newType === "portal" ? { portal: portal ?? {} } : {}),
            });
          }}
        >
          <SelectTrigger id="sidebar-trigger-type" aria-label={t("triggerPanel.typeLabel")} class="text-xs">
            {@render triggerChip(draftTrigger.type)}
          </SelectTrigger>
          <SelectContent>
            {#each triggerTypes as triggerType (triggerType)}
              <SelectItem value={triggerType} label={triggerTypeLabel(triggerType, $extensions)} class="text-xs">
                {@render triggerChip(triggerType)}
              </SelectItem>
            {/each}
          </SelectContent>
        </Select>
        {#if validationErrors.get("trigger.type")}
          <span class="text-xs text-destructive">{validationErrors.get("trigger.type")}</span>
        {/if}
        {@render triggerTypeInfo()}
      </div>
      {#if draftTrigger.type === "portal"}
        {@render portalEditor()}
      {:else if shownRefMode === "required"}
        {@const refOptions = availableTriggerRefs[draftTrigger.type] ?? []}
        <div class="flex flex-col gap-1" data-field="ref">
          <label for="sidebar-trigger-ref" class="text-xs font-medium text-muted-foreground"
            >{t("triggerPanel.ref")}</label
          >
          <NativeSelect
            id="sidebar-trigger-ref"
            value={draftTrigger.ref}
            disabled={metaLoading}
            onchange={(e) => {
              if (!draftTrigger) return;
              const ref = (e.target as HTMLSelectElement).value;
              onTriggerChange({ ...draftTrigger, ref });
              const newErrors = new Map(validationErrors);
              if (ref) {
                newErrors.delete("trigger.ref");
              }
              onValidationErrorsChange(newErrors);
            }}
            size="sm"
          >
            <option value="">{t("triggerPanel.selectRef")}</option>
            {#each refOptions as ref}
              <option value={ref}>{ref}</option>
            {/each}
            {#if draftTrigger.ref && !refOptions.includes(draftTrigger.ref)}
              <option value={draftTrigger.ref}>{t("triggerPanel.notFound", { ref: draftTrigger.ref })}</option>
            {/if}
          </NativeSelect>
          {#if metaLoading}
            <span class="text-xs text-muted-foreground">{t("triggerPanel.loadingRefs")}</span>
          {:else if refOptions.length === 0}
            <span class="text-xs text-muted-foreground">{t("triggerPanel.noRefs")}</span>
          {/if}
          {#if validationErrors.get("trigger.ref")}
            <span class="text-xs text-destructive">{validationErrors.get("trigger.ref")}</span>
          {/if}
          {#if draftTrigger.type === "webhook" && draftTrigger.ref && refOptions.includes(draftTrigger.ref)}
            {@render webhookEndpoint(draftTrigger.ref)}
          {/if}
        </div>
      {/if}
      <div data-field="outputSchema">
        <OutputSchemaEditor
          value={draftTrigger.outputSchema}
          {workflowName}
          source={{ kind: "trigger" }}
          builtin={builtinOutputSchema}
          onChange={(outputSchema) => {
            if (!draftTrigger) return;
            const { outputSchema: _old, ...rest } = draftTrigger;
            onTriggerChange(outputSchema ? { ...rest, outputSchema } : rest);
          }}
        />
      </div>
    {:else}
      {@render triggerTypeInfo()}
      {#if trigger.type === "portal"}
        {@render portalSummary()}
      {/if}
      {#if trigger.ref}
        {@const refHref = triggerRefHref(trigger.type, trigger.ref)}
        <div class="flex flex-col gap-1.5" data-field="ref">
          <div class="flex items-center gap-2">
            <span class="text-xs font-medium text-muted-foreground">{t("triggerPanel.refLabel")}</span>
            {#if refHref}
              <a
                href={refHref}
                class="font-mono text-xs text-primary hover:underline"
                title={t("triggerPanel.openRef", { ref: trigger.ref })}
                >{trigger.ref}</a
              >
            {:else}
              <Badge variant="outline">{trigger.ref}</Badge>
            {/if}
          </div>
          {#if trigger.type === "webhook"}
            {@render webhookEndpoint(trigger.ref)}
          {/if}
        </div>
      {/if}
      <div data-field="outputSchema">
        <OutputSchemaEditor
          value={trigger.outputSchema}
          readonly
          source={{ kind: "trigger" }}
          builtin={builtinOutputSchema}
        />
      </div>
    {/if}
  </div>
</div>
