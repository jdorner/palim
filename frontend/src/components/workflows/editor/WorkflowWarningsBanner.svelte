<!--
  @component
  Collapsible banner listing a workflow's template/config warnings. Collapsed
  by default so it stays compact; the header count still signals the issues.
  With `onSelect`, each warning is a button that leads to the step or trigger
  field it is about.
-->
<script lang="ts">
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import { slide } from "svelte/transition";
import { t } from "$lib/i18n.svelte";
import { type WorkflowWarning, warningLocation } from "$lib/workflows/workflowDetail";

interface Props {
  /** Warnings to list; the banner is hidden when empty. */
  warnings: WorkflowWarning[];
  /** Called with a clicked warning; without it the warnings are plain text. */
  onSelect?: (warning: WorkflowWarning) => void;
}

let { warnings, onSelect }: Props = $props();

let expanded = $state(false);
</script>

{#if warnings.length > 0}
  <div class="warning-box mb-4 px-3 py-2 text-sm shrink-0">
    <button
      type="button"
      class="flex w-full items-center gap-1.5 font-medium text-left"
      aria-expanded={expanded}
      onclick={() => {
        expanded = !expanded;
      }}
    >
      <CaretRightIcon size={12} aria-hidden="true" class="transition-transform {expanded ? "rotate-90" : ""}" />
      <WarningIcon size={14} aria-hidden="true" />
      {t("workflows.templateIssuesHeader", { count: warnings.length })}
    </button>
    {#if expanded}
      <ul class="list-disc list-inside text-xs space-y-0.5 mt-1" transition:slide={{ duration: 100 }}>
        {#each warnings as warning}
          <li>
            {#if onSelect}
              <button
                type="button"
                class="text-left hover:underline"
                title={t("workflows.showWarningField")}
                onclick={() => onSelect(warning)}
              >
                <span class="font-mono">{warningLocation(warning)}</span>: {warning.message}
              </button>
            {:else}
              <span class="font-mono">{warningLocation(warning)}</span>: {warning.message}
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}
