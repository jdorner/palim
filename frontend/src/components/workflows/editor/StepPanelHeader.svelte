<!--
  Colored header bar for the workflow step / trigger detail panel (docked
  sidebar and floating node popup). Shows the step type icon and label as the
  title, the step slug as an optional subtitle, an optional badge (e.g. the
  step's run status), and icon buttons to open the step in the editor, to
  switch between form and JSON view and to close the panel.
-->
<script lang="ts">
import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import TextboxIcon from "phosphor-svelte/lib/TextboxIcon";
import TreeViewIcon from "phosphor-svelte/lib/TreeViewIcon";
import XIcon from "phosphor-svelte/lib/XIcon";
import type { Snippet } from "svelte";
import { t } from "$lib/i18n.svelte";
import { visualForStepType } from "$lib/workflows/graph/nodeVisuals";
import { categoryForType, iconIdForType, labelForStepType } from "$lib/workflows/stepTypes";
import { extensionTriggerType } from "$lib/workflows/triggerTypes";

interface Props {
  /** Step type identifier ("trigger" for the trigger node). */
  type: string;
  /** Trigger subtype (only used when `type` is "trigger"). */
  triggerType?: string;
  /** Optional secondary line (e.g. the step slug). */
  subtitle?: string;
  /** Optional content shown before the buttons (rendered on the colored band). */
  badge?: Snippet;
  /** Whether the JSON view is currently shown. */
  jsonView?: boolean;
  /** Toggle between form and JSON view; the toggle button is hidden when omitted. */
  onToggleJson?: () => void;
  /** Whether the variable picker is open. */
  variablesOpen?: boolean;
  /** Open/close the variable picker; the button is hidden when omitted. */
  onToggleVariables?: () => void;
  /** Open the step (or trigger) in the workflow editor; the button is hidden when omitted. */
  onEdit?: () => void;
  /** Close the panel. */
  onclose: () => void;
}

let {
  type,
  triggerType,
  subtitle,
  badge,
  jsonView = false,
  onToggleJson,
  variablesOpen = false,
  onToggleVariables,
  onEdit,
  onclose,
}: Props = $props();

let visual = $derived(
  type === "trigger"
    ? visualForStepType("trigger", {
        triggerType,
        iconId: triggerType ? extensionTriggerType(triggerType)?.icon : undefined,
      })
    : visualForStepType(type, { iconId: iconIdForType(type), category: categoryForType(type) }),
);
let title = $derived(labelForStepType(type, triggerType));
</script>

<div class="relative shrink-0 flex items-center gap-2.5 px-3 py-1.5 text-white {visual.tileClass}">
  <!-- Subtle sheen so the flat category color reads as a header band -->
  <div class="pointer-events-none absolute inset-0 bg-linear-to-r from-black/10 to-white/15" aria-hidden="true"></div>
  <span class="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-white/20">
    <visual.icon size={17} weight="bold" aria-hidden="true" />
  </span>
  <div class="relative flex-1 min-w-0 flex flex-col leading-tight">
    <span class="text-sm font-semibold truncate">{title}</span>
    {#if subtitle}
      <span class="text-[11px] text-white/80 font-mono truncate">{subtitle}</span>
    {/if}
  </div>
  {#if badge}
    <div class="relative shrink-0">{@render badge()}</div>
  {/if}
  <div class="relative flex items-center gap-0.5 shrink-0">
    {#if onEdit}
      <button
        type="button"
        class="p-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/20 transition-colors"
        onclick={onEdit}
        aria-label={t("stepPanel.editInEditor")}
        title={t("stepPanel.editInEditor")}
      >
        <PencilSimpleIcon size={16} weight="bold" aria-hidden="true" />
      </button>
    {/if}
    {#if onToggleVariables}
      <button
        type="button"
        class="p-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/20 transition-colors {variablesOpen
          ? "bg-white/25 text-white"
          : ""}"
        onclick={onToggleVariables}
        data-variable-picker-toggle
        aria-pressed={variablesOpen}
        aria-label={t("variablePicker.toggle")}
        title={t("variablePicker.toggleTitle")}
      >
        <TreeViewIcon size={16} weight="bold" aria-hidden="true" />
      </button>
    {/if}
    {#if onToggleJson}
      <button
        type="button"
        class="p-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/20 transition-colors"
        onclick={onToggleJson}
        aria-label={jsonView ? t("stepPanel.showForm") : t("stepPanel.showJson")}
        title={jsonView ? t("stepPanel.formView") : t("stepPanel.jsonView")}
      >
        {#if jsonView}
          <TextboxIcon size={16} weight="bold" aria-hidden="true" />
        {:else}
          <BracketsCurlyIcon size={16} weight="bold" aria-hidden="true" />
        {/if}
      </button>
    {/if}
    <button
      type="button"
      class="p-1.5 rounded-md text-white/85 hover:text-white hover:bg-white/20 transition-colors"
      onclick={onclose}
      aria-label={t("stepPanel.closePanel")}
      title={t("common.close")}
    >
      <XIcon size={16} weight="bold" aria-hidden="true" />
    </button>
  </div>
</div>
