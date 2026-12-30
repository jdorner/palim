<script lang="ts">
import { authFetch } from "$lib/auth";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";
import { workflowHref } from "$lib/present/presentLinks";
import { toast } from "$lib/toast.svelte";
import { restoreWorkflowVersion } from "$lib/workflows/workflowApproval";
import { describeWorkflowDeletion } from "$lib/workflows/workflowDeletion";
import type { WorkflowWithoutFile } from "$shared/workflows";
import DeleteButton from "../common/DeleteButton.svelte";

/**
 * Notice about workflows whose file is gone or invalid: look at their runs,
 * bring a version back, or delete the workflow for good.
 */
interface Props {
  workflows: WorkflowWithoutFile[];
  /** Whether the user may decide; without it the notice only informs. */
  canManage: boolean;
  /** Whether it stands in the workflow list: with a heading, and names that link to the workflow's page. */
  linked?: boolean;
  /** Called after a workflow was restored or deleted, or the attempt was refused. */
  onChanged: () => void | Promise<void>;
}

let { workflows, canManage, linked = true, onChanged }: Props = $props();

let confirming = $state<WorkflowWithoutFile | null>(null);
let busy = $state(false);

async function restore() {
  if (!confirming || confirming.version === null || busy) return;
  const { name, version } = confirming;
  confirming = null;
  busy = true;
  try {
    const result = await restoreWorkflowVersion(authFetch, name, version, null);
    if (result.ok) toast.success(t("workflows.restored", { name, number: version }));
    else toast.error(t("workflows.restoreFailed", { name, error: result.error }));
    await onChanged();
  } finally {
    busy = false;
  }
}

/** What is wrong with a workflow, and how many runs are left of it. */
function reason({ approved, invalidFile, version, runs }: WorkflowWithoutFile): string {
  if (invalidFile !== null) return t("workflows.restorableInvalid", { file: invalidFile, number: version ?? "" });
  const text = approved ? t("workflows.restorableMissing") : t("workflows.restorableUnapproved");
  return runs > 0 ? `${text} ${t("workflows.restorableRuns", { count: runs })}` : text;
}

function restoreText({ approved, invalidFile }: WorkflowWithoutFile): string {
  if (invalidFile !== null) return t("workflows.restoreInvalidMessage", { file: invalidFile });
  return approved ? t("workflows.restoreMissingMessage") : t("workflows.restoreUnapprovedMessage");
}
</script>

{#if workflows.length > 0}
  <div class="warning-box space-y-2 px-3 py-2">
    {#if linked}
      <p class="text-sm font-medium">{t("workflows.restorableTitle")}</p>
    {/if}
    <ul class="space-y-2">
      {#each workflows as wf (wf.name)}
        <li class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <span class="min-w-48 flex-1 break-words">
            {#if linked && wf.invalidFile === null}
              <a class="font-medium underline" href={workflowHref(wf.name)}>{wf.name}</a>:
            {:else}
              <span class="font-medium">{wf.name}</span>:
            {/if}
            {reason(wf)}
          </span>
          {#if canManage}
            <span class="flex items-center gap-2">
              {#if wf.version !== null}
                <Button size="xs" variant="outline" disabled={busy} onclick={() => (confirming = wf)}>
                  {t("workflows.restoreVersion", { number: wf.version })}
                </Button>
              {/if}
              {#if wf.invalidFile === null}
                <DeleteButton
                  url="/ext/workflows/{wf.name}"
                  confirmTitle={t("workflows.deleteTitle")}
                  confirmMessage={() => describeWorkflowDeletion(authFetch, wf.name)}
                  size="xs"
                  iconOnly
                  onDeleted={onChanged}
                />
              {/if}
            </span>
          {/if}
        </li>
      {/each}
    </ul>
  </div>
{/if}

<AlertDialog
  open={confirming !== null}
  title={t("workflows.restoreTitle", { number: confirming?.version ?? "" })}
  description={confirming ? restoreText(confirming) : ""}
  confirmLabel={t("workflows.restore")}
  confirmVariant="default"
  onConfirm={restore}
  onCancel={() => (confirming = null)}
/>
