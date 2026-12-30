<script lang="ts">
import GitDiffIcon from "phosphor-svelte/lib/GitDiffIcon";
import SealQuestionIcon from "phosphor-svelte/lib/SealQuestionIcon";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Button } from "$lib/components/ui/button";
/**
 * Banner shown while a workflow waits for a decision: nobody approved it, it
 * was renamed, or its file has a change nobody approved. Owns the confirmations; the page
 * performs the actions.
 */
import { t } from "$lib/i18n.svelte";
import { formatTimestamp } from "$lib/utils";
import type { WorkflowApproval } from "$shared/workflows";
import WorkflowChangesDialog from "./WorkflowChangesDialog.svelte";

interface Props {
  /** Workflow name. */
  name: string;
  approval: WorkflowApproval;
  /** Whether automatic starts are on, so approving a change puts it live. */
  autoStart: boolean;
  /** Edit mode: saving approves, so no actions are offered. */
  editing?: boolean;
  /** Whether the user may decide; without it the banner only informs. */
  canDecide: boolean;
  /** Whether a decision is in flight. */
  busy: boolean;
  /** Approves the shown definition; `true` also turns automatic starts on. */
  onApprove: (autoStart?: true) => void;
  /** Discards the change (after confirmation). */
  onDiscard: () => void;
}

let { name, approval, autoStart, editing = false, canDecide, busy, onApprove, onDiscard }: Props = $props();

let confirming = $state<"activate" | "discard" | null>(null);
let showingChanges = $state(false);
const showActions = $derived(canDecide && !editing);
const renamedFrom = $derived(approval.renamedFrom);
/** The approved version the file is compared with, and the name it is stored under. */
const compared = $derived(
  renamedFrom ? { name: renamedFrom.name, version: renamedFrom.version } : { name, version: approval.version },
);

const title = $derived.by(() => {
  if (renamedFrom) return t("workflows.approvalRenamedTitle", { name: renamedFrom.name });
  return approval.state === "none" ? t("workflows.approvalNoneTitle") : t("workflows.approvalPendingTitle");
});

const message = $derived.by(() => {
  if (renamedFrom) {
    if (!canDecide) return t("workflows.approvalRenamedOthers");
    if (editing) return t("workflows.approvalRenamedEditing");
    return renamedFrom.autoStart ? t("workflows.approvalRenamedLive") : t("workflows.approvalRenamed");
  }
  if (approval.state === "none") {
    if (!canDecide) return t("workflows.approvalNoneOthers");
    return editing ? t("workflows.approvalNoneEditing") : t("workflows.approvalNone");
  }
  if (editing) return t("workflows.approvalPendingEditing");
  const pending = autoStart ? "workflows.approvalPendingLive" : "workflows.approvalPending";
  return t(canDecide ? pending : "workflows.approvalPendingOthers", {
    number: approval.version ?? "",
    time: formatTimestamp(approval.approvedAt ?? undefined, "—"),
  });
});
</script>

{#if approval.state !== "approved"}
  <div
    class="mb-4 px-3 py-2 rounded-md border border-sky-500/50 bg-sky-500/10 text-sm shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2"
  >
    <SealQuestionIcon size={16} class="text-sky-600 dark:text-sky-400 shrink-0" aria-hidden="true" />
    <p class="flex-1 min-w-48 text-sky-700 dark:text-sky-300">
      <span class="font-medium">{title}</span>
      {message}
      {#if renamedFrom && canDecide}
        {t("workflows.approvalRenamedGrants", { name: renamedFrom.name })}
      {/if}
    </p>
    <div class="flex flex-wrap items-center gap-2">
      {#if compared.version !== null}
        <Button size="sm" variant="outline" onclick={() => (showingChanges = true)}>
          <GitDiffIcon size={14} class="mr-1.5" aria-hidden="true" />
          {t("workflows.showChanges")}
        </Button>
      {/if}
      {#if showActions}
        {#if approval.state === "none"}
          {const live = $derived(renamedFrom?.autoStart === true)}
          <Button size="sm" variant={live ? "default" : "outline"} disabled={busy} onclick={() => onApprove()}>
            {t("workflows.approve")}
          </Button>
          {#if !live}
            <Button size="sm" disabled={busy} onclick={() => (confirming = "activate")}>
              {t("workflows.approveAndActivate")}
            </Button>
          {/if}
        {:else}
          <Button size="sm" variant="outline" disabled={busy} onclick={() => (confirming = "discard")}>
            {t("workflows.discardChange")}
          </Button>
          <Button size="sm" disabled={busy} onclick={() => onApprove()}>{t("workflows.approveChange")}</Button>
        {/if}
      {/if}
    </div>
  </div>
{/if}

{#if showingChanges && approval.state !== "approved" && compared.version !== null}
  <WorkflowChangesDialog
    {name}
    title={t("workflows.changesTitle")}
    description={t("workflows.changesSince", { number: compared.version })}
    from={compared.version}
    fromName={compared.name}
    to="file"
    revision={approval.hash}
    onClose={() => (showingChanges = false)}
  >
    {#snippet footer(fileHash)}
      {#if showActions}
        <!-- Only what is shown can be decided: the file may have changed since the page loaded it. -->
        {const blocked = $derived(busy || fileHash !== approval.hash)}
        {#if approval.state === "pending"}
          <Button
            size="sm"
            variant="outline"
            disabled={blocked}
            onclick={() => {
              showingChanges = false;
              confirming = "discard";
            }}
          >
            {t("workflows.discardChange")}
          </Button>
        {/if}
        <Button
          size="sm"
          disabled={blocked}
          onclick={() => {
            showingChanges = false;
            onApprove();
          }}
        >
          {approval.state === "pending" ? t("workflows.approveChange") : t("workflows.approve")}
        </Button>
      {:else}
        <Button size="sm" variant="outline" onclick={() => (showingChanges = false)}>{t("common.close")}</Button>
      {/if}
    {/snippet}
  </WorkflowChangesDialog>
{/if}

<AlertDialog
  open={confirming !== null}
  title={confirming === "discard" ? t("workflows.discardChangeTitle") : t("workflows.activateTitle")}
  description={confirming === "discard"
    ? t("workflows.discardChangeMessage", { number: approval.version ?? "" })
    : t("workflows.activateMessage")}
  confirmLabel={confirming === "discard" ? t("workflows.discardChange") : t("workflows.approveAndActivate")}
  confirmVariant={confirming === "discard" ? "destructive" : "default"}
  onConfirm={() => {
    const action = confirming;
    confirming = null;
    if (action === "discard") onDiscard();
    else onApprove(true);
  }}
  onCancel={() => {
    confirming = null;
  }}
/>
