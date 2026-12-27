<!--
  @component
  Collapsible banner listing a workflow's template/config warnings. Collapsed
  by default so it stays compact; the header count still signals the issues.
  With `onSelect`, each warning is a button that leads to the step or trigger
  field it is about. A warning about a connection whose consumers do not allow
  the workflow offers, to users who may manage connections, to allow it there
  (after a confirmation).
-->
<script lang="ts">
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import { slide } from "svelte/transition";
import { authFetch } from "$lib/auth";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Button } from "$lib/components/ui/button";
import { allowConnectionConsumers } from "$lib/connections/connectionAccess";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { toast } from "$lib/toast.svelte";
import { type WorkflowWarning, warningLocation } from "$lib/workflows/workflowDetail";

interface Props {
  /** Warnings to list; the banner is hidden when empty. */
  warnings: WorkflowWarning[];
  /** Called with a clicked warning; without it the warnings are plain text. */
  onSelect?: (warning: WorkflowWarning) => void;
  /** Called after access to a connection was allowed, to refresh the warnings. */
  onAllowed?: () => void;
}

let { warnings, onSelect, onAllowed }: Props = $props();

let expanded = $state(false);

type AllowConsumer = NonNullable<WorkflowWarning["allowConsumer"]>;

/** Allowing access changes a connection, which needs `secrets:write`. */
const canAllow = $derived(identity.can("manage", "Secret"));
/** The grant awaiting confirmation, or null. */
let confirming = $state<AllowConsumer | null>(null);
let allowing = $state(false);

/**
 * Adds the workflow to the connection's consumers.
 *
 * @param grant - The connection and the workflow's consumer identity
 */
async function allow(grant: AllowConsumer) {
  if (allowing) return;
  allowing = true;
  try {
    await allowConnectionConsumers(authFetch, grant.connection, [grant.consumer]);
    toast.success(t("workflows.allowConnectionDone", { connection: grant.connection }));
    onAllowed?.();
  } catch (err) {
    toast.error(t("workflows.allowConnectionFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    allowing = false;
  }
}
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
            {#if warning.allowConsumer && canAllow}
              {const grant = $derived(warning.allowConsumer)}
              <Button
                size="xs"
                variant="outline"
                class="ml-1 align-baseline"
                disabled={allowing}
                onclick={() => (confirming = grant)}
              >
                {t("workflows.allowConnection")}
              </Button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}

<AlertDialog
  open={confirming !== null}
  title={t("workflows.allowConnectionTitle", { connection: confirming?.connection ?? "" })}
  description={t("workflows.allowConnectionMessage", {
    consumer: confirming?.consumer ?? "",
    connection: confirming?.connection ?? "",
  })}
  confirmLabel={t("workflows.allowConnection")}
  cancelLabel={t("common.cancel")}
  confirmVariant="default"
  onConfirm={() => {
    const grant = confirming;
    confirming = null;
    if (grant) allow(grant);
  }}
  onCancel={() => {
    confirming = null;
  }}
/>
