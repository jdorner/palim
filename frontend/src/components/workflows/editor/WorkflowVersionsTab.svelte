<script lang="ts">
import ClockCounterClockwiseIcon from "phosphor-svelte/lib/ClockCounterClockwiseIcon";
import GitDiffIcon from "phosphor-svelte/lib/GitDiffIcon";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { t } from "$lib/i18n.svelte";
import { toast } from "$lib/toast.svelte";
import { formatTimestamp } from "$lib/utils";
import { restoreWorkflowVersion } from "$lib/workflows/workflowApproval";
import { fetchVersions } from "$lib/workflows/workflowVersions";
import type { WorkflowApproval, WorkflowVersionSummary } from "$shared/workflows";
import WorkflowChangesDialog from "./WorkflowChangesDialog.svelte";

/**
 * Versions tab of the workflow page: the stored versions with who approved
 * them, what each one changed, and going back to one.
 */
interface Props {
  workflowName: string;
  approval: WorkflowApproval;
  /** Loads the list again when it changes. */
  revision: string;
  /** Whether going back to a version is offered. */
  canRestore: boolean;
  /** Called after a version was restored or the attempt was refused. */
  onRestored: () => void | Promise<void>;
}

let { workflowName, approval, revision, canRestore, onRestored }: Props = $props();

let versions = $state.raw<WorkflowVersionSummary[] | null>(null);
let error = $state<string | null>(null);
/** The version whose dialog is open, and what for. */
let shown = $state<{ version: WorkflowVersionSummary; restore: boolean } | null>(null);
let restoring = $state(false);

$effect(() => {
  void revision;
  let outdated = false;
  fetchVersions(authFetch, workflowName)
    .then((list) => {
      if (outdated) return;
      versions = list;
      error = null;
    })
    .catch((err) => {
      if (!outdated) error = err instanceof Error ? err.message : String(err);
    });
  return () => {
    outdated = true;
  };
});

/** The version stored before another one, if it still exists. */
function previousOf(version: WorkflowVersionSummary): number | null {
  return versions?.find((v) => v.number < version.number)?.number ?? null;
}

async function restore(hash: string) {
  if (!shown || restoring) return;
  const { number } = shown.version;
  restoring = true;
  try {
    const result = await restoreWorkflowVersion(authFetch, workflowName, number, hash);
    if (result.ok) toast.success(t("workflows.restored", { name: workflowName, number }));
    else toast.error(t("workflows.restoreFailed", { name: workflowName, error: result.error }));
    shown = null;
    await onRestored();
  } finally {
    restoring = false;
  }
}

function approvedText({ approvedAt, approvedBy, origin }: WorkflowVersionSummary): string {
  if (approvedAt === null) return t("workflows.versionNotApproved");
  const time = formatTimestamp(approvedAt);
  if (origin === "migration") return t("workflows.versionMigrated", { time });
  return approvedBy ? t("workflows.versionApprovedBy", { name: approvedBy, time }) : time;
}
</script>

{#snippet label(version: WorkflowVersionSummary)}
  <span class="inline-flex items-center gap-2">
    <span class="font-medium">{t("runs.version", { number: version.number })}</span>
    {#if version.current}
      <Badge variant="secondary" title={t("workflows.versionCurrentHint")}>{t("workflows.versionCurrent")}</Badge>
    {/if}
  </span>
{/snippet}

{#snippet actions(version: WorkflowVersionSummary)}
  <Button size="xs" variant="outline" onclick={() => (shown = { version, restore: false })}>
    <GitDiffIcon size={14} class="mr-1" aria-hidden="true" />
    {previousOf(version) === null ? t("workflows.showContent") : t("workflows.showChanges")}
  </Button>
  {#if canRestore && !version.current}
    <Button size="xs" variant="outline" onclick={() => (shown = { version, restore: true })}>
      <ClockCounterClockwiseIcon size={14} class="mr-1" aria-hidden="true" />
      {t("workflows.restore")}
    </Button>
  {/if}
{/snippet}

{#if error}
  <div class="error-card">
    <p class="error-card-message">{t("workflows.versionsLoadFailed")}</p>
    <p class="error-card-detail">{error}</p>
  </div>
{:else if versions === null}
  <LoadingIndicator />
{:else if versions.length === 0}
  <p class="text-sm text-muted-foreground text-center mt-3">{t("workflows.versionsEmpty")}</p>
{:else}
  <div class="responsive-cards">
    {#each versions as version (version.number)}
      <div class="rounded-md border border-border p-4 space-y-3">
        {@render label(version)}
        <p class="text-xs text-muted-foreground">{approvedText(version)}</p>
        <div class="flex flex-wrap items-center gap-2">{@render actions(version)}</div>
      </div>
    {/each}
  </div>

  <div class="responsive-table rounded-md border border-border">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{t("runs.colVersion")}</TableHead>
          <TableHead>{t("workflows.colApproved")}</TableHead>
          <TableHead class="text-right">{t("common.actions")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each versions as version (version.number)}
          <TableRow>
            <TableCell>{@render label(version)}</TableCell>
            <TableCell class="text-sm text-muted-foreground">{approvedText(version)}</TableCell>
            <TableCell class="text-right">
              <div class="inline-flex items-center justify-end gap-2">{@render actions(version)}</div>
            </TableCell>
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>
{/if}

{#if shown}
  {const { version, restore: isRestore } = $derived(shown)}
  {const previous = $derived(previousOf(version))}
  <WorkflowChangesDialog
    name={workflowName}
    title={isRestore
      ? t("workflows.restoreTitle", { number: version.number })
      : t("runs.version", { number: version.number })}
    description={isRestore
      ? approval.state === "pending"
        ? t("workflows.restorePendingMessage", { number: version.number })
        : t("workflows.restoreMessage", { number: version.number })
      : previous === null
        ? undefined
        : t("workflows.changesSince", { number: previous })}
    from={isRestore ? "file" : previous}
    to={version.number}
    revision={isRestore ? approval.hash : ""}
    onClose={() => (shown = null)}
  >
    {#snippet footer(fileHash)}
      {#if isRestore}
        <Button size="sm" variant="outline" onclick={() => (shown = null)}>{t("common.cancel")}</Button>
        <Button size="sm" disabled={fileHash === null || restoring} onclick={() => fileHash && restore(fileHash)}>
          {t("workflows.restoreVersion", { number: version.number })}
        </Button>
      {:else}
        <Button size="sm" variant="outline" onclick={() => (shown = null)}>{t("common.close")}</Button>
      {/if}
    {/snippet}
  </WorkflowChangesDialog>
{/if}
