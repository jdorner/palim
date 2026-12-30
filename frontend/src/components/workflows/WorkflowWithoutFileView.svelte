<script lang="ts">
import { onDestroy, type Snippet } from "svelte";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";
import { workflowStore } from "$lib/workflows/runs/workflowRunStore.svelte";
import type { WorkflowRunSummary } from "$lib/workflows/workflowDetail";
import { fetchRuns, fetchWithoutFile } from "$lib/workflows/workflowVersions";
import type { WorkflowWithoutFile } from "$shared/workflows";
import { navigate } from "../../router";
import WorkflowRunsTab from "./runs/WorkflowRunsTab.svelte";
import WorkflowRestoreNotice from "./WorkflowRestoreNotice.svelte";

/**
 * Workflow page when the workflow could not be loaded: when its file is gone,
 * what is left of it (restore, delete, runs), otherwise the error.
 */
interface Props {
  name: string;
  canManage: boolean;
  /** Called after the workflow was restored or deleted, or an attempt was refused. */
  onChanged: () => void | Promise<void>;
  /** The error to show when the file is not simply gone. */
  failure: Snippet;
}

let { name, canManage, onChanged, failure }: Props = $props();

let entry = $state<WorkflowWithoutFile | null>(null);
let runs = $state.raw<WorkflowRunSummary[]>([]);
let loading = $state(true);

async function load() {
  // Best effort: without an answer the page shows the error it has.
  const [list, freshRuns] = await Promise.all([
    fetchWithoutFile(authFetch).catch(() => []),
    fetchRuns(authFetch, name).catch(() => []),
  ]);
  entry = list.find((wf) => wf.name === name) ?? null;
  runs = freshRuns;
  loading = false;
}
void load();

const unsubscribe = workflowStore.subscribe((msg) => {
  if (["workflow_completed", "workflow_failed", "workflow_run_removed"].includes(msg.type)) void load();
});
onDestroy(unsubscribe);
</script>

{#if loading}
  <LoadingIndicator />
{:else}
  <div class="space-y-6">
    {#if entry}
      <div class="flex items-center gap-3">
        <Button size="sm" variant="outline" onclick={() => navigate("/workflows")}>
          &laquo;&nbsp;{t("common.back")}
        </Button>
        <h2 class="truncate text-lg font-semibold">{name}</h2>
      </div>
      <WorkflowRestoreNotice workflows={[entry]} {canManage} linked={false} {onChanged} />
    {:else}
      {@render failure()}
    {/if}
    {#if runs.length > 0}
      <section class="space-y-3">
        <h3 class="text-sm font-semibold">{t("workflows.tabRuns", { count: entry?.runs ?? runs.length })}</h3>
        <WorkflowRunsTab workflowName={name} {runs} canRerun={false} onRunChanged={load} />
      </section>
    {/if}
  </div>
{/if}
