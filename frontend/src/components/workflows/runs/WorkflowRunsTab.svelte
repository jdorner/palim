<script lang="ts">
import CaretLeftIcon from "phosphor-svelte/lib/CaretLeftIcon";
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import StatusDot from "$lib/components/StatusDot.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { t } from "$lib/i18n.svelte";
/**
 * Paginated run history for a workflow: cards on small screens, a table on
 * desktop. Actions: Cancel while a run is in flight (it ends failed and stays
 * listed), Run again (opens the new run) and Delete once it finished.
 */
import { statusLabel } from "$lib/i18nCore";
import { identity } from "$lib/identity.svelte";
import { formatTimestamp, isFinished, isRunCancellable, runDisplayStatus } from "$lib/utils";
import type { WorkflowRunSummary } from "$lib/workflows/workflowDetail";
import { navigate } from "../../../router";
import CancelButton from "../../common/CancelButton.svelte";
import DeleteButton from "../../common/DeleteButton.svelte";
import RerunButton from "../../common/RerunButton.svelte";

interface Props {
  /** Workflow name, used to build run detail links. */
  workflowName: string;
  /** Runs, newest first. */
  runs: WorkflowRunSummary[];
  /** Whether runs can be started again; not without the workflow. */
  canRerun?: boolean;
  /** Called after a run was cancelled or deleted, so the parent can refresh. */
  onRunChanged: () => void | Promise<void>;
}

let { workflowName, runs, canRerun = true, onRunChanged }: Props = $props();

const canWrite = $derived(identity.can("update", "WorkflowRun"));

const RUNS_PAGE_SIZE = 10;

let runsPage = $state(1);
let runsTotalPages = $derived(Math.max(1, Math.ceil(runs.length / RUNS_PAGE_SIZE)));
let paginatedRuns = $derived(runs.slice((runsPage - 1) * RUNS_PAGE_SIZE, runsPage * RUNS_PAGE_SIZE));

// Clamp page if runs disappear
$effect(() => {
  if (runsPage > runsTotalPages) {
    runsPage = runsTotalPages;
  }
});
</script>

<!-- Execution status: dot plus translated label -->
{#snippet runStatus(status: string)}
  <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
    <StatusDot {status} />
    {statusLabel(status)}
  </span>
{/snippet}

{#snippet runLink(runId: string, testRun: boolean | undefined)}
  <span class="inline-flex items-center gap-2">
    <a href="#/workflows/{workflowName}/runs/{runId}" class="text-left">
      <code class="text-xs font-mono font-medium">{runId.slice(0, 8)}</code>
    </a>
    {#if testRun}
      <Badge variant="outline" title={t("runs.testRunHint")}>{t("runs.testRun")}</Badge>
    {/if}
  </span>
{/snippet}

<!-- Cancel while in flight; Run again and Delete once finished. Delete is always rightmost. -->
{#snippet runActions(runId: string, status: string, size: "xs" | "sm")}
  {#if isRunCancellable(status)}
    <CancelButton url="/ext/workflows/runs/{runId}/cancel" {size} onCancelled={onRunChanged} />
  {/if}
  {#if canRerun && isFinished(status)}
    <RerunButton
      {runId}
      {size}
      onStarted={(newRunId) => {
        navigate("/workflows/:name/runs/:runId", { params: { name: workflowName, runId: newRunId } });
      }}
    />
  {/if}
  {#if isFinished(status)}
    <DeleteButton
      url="/ext/workflows/runs/{runId}"
      confirmTitle={t("runs.deleteTitle")}
      confirmMessage={t("runs.deleteConfirm", { id: runId.slice(0, 8) })}
      {size}
      iconOnly
      onDeleted={onRunChanged}
    />
  {:else if size === "sm"}
    <!-- Keeps Delete's slot so the other actions stay aligned across rows -->
    <span class="size-9 shrink-0" aria-hidden="true"></span>
  {/if}
{/snippet}

{#if runs.length === 0}
  <p class="text-sm text-muted-foreground text-center mt-3">{t("runs.empty")}</p>
{:else}
  <!-- Mobile & Tablet: Card layout -->
  <div class="responsive-cards">
    {#each paginatedRuns as run (run.runId)}
      <div class="rounded-md border border-border p-4 space-y-3">
        <div class="flex items-center justify-between gap-2">
          {@render runLink(run.runId, run.testRun)}
          {@render runStatus(runDisplayStatus(run.status, run.steps))}
        </div>

        <!-- Floated, so that only the first line gives up width for the version. -->
        <div class="flow-root text-xs leading-5 text-muted-foreground">
          {#if run.version != null}
            <span class="float-right ml-4" title={t("runs.versionHint")}
              >{t("runs.version", { number: run.version })}</span
            >
          {/if}
          <span class="mr-4 inline-block">{t("runs.started", { time: formatTimestamp(run.startedAt) })}</span>
          <span class="inline-block">{t("runs.completed", { time: formatTimestamp(run.completedAt, "—") })}</span>
        </div>

        {#if canWrite && (isRunCancellable(run.status) || isFinished(run.status))}
          <div class="flex flex-wrap items-center gap-2">
            {@render runActions(run.runId, run.status, "xs")}
          </div>
        {/if}
      </div>
    {/each}
  </div>

  <!-- Desktop: Table layout -->
  <div class="responsive-table rounded-md border border-border">
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead class="w-md">{t("runs.colRunId")}</TableHead>
          <TableHead class="w-1 pr-6 text-right" title={t("runs.versionHint")}>{t("runs.colVersion")}</TableHead>
          <TableHead>{t("runs.colStarted")}</TableHead>
          <TableHead>{t("jobs.colCompleted")}</TableHead>
          <TableHead class="min-w-[10em]">{t("jobs.colStatus")}</TableHead>
          {#if canWrite}
            <TableHead class="text-right">{t("common.actions")}</TableHead>
          {/if}
        </TableRow>
      </TableHeader>
      <TableBody>
        {#each paginatedRuns as run (run.runId)}
          <TableRow>
            <TableCell> {@render runLink(run.runId, run.testRun)} </TableCell>
            <TableCell class="w-1 pr-6 text-right text-sm text-muted-foreground tabular-nums"
              >{run.version ?? "—"}</TableCell
            >
            <TableCell class="text-sm text-muted-foreground">
              {formatTimestamp(run.startedAt)}
            </TableCell>
            <TableCell class="text-sm text-muted-foreground">
              {formatTimestamp(run.completedAt, "—")}
            </TableCell>
            <TableCell> {@render runStatus(runDisplayStatus(run.status, run.steps))} </TableCell>
            {#if canWrite}
              <TableCell class="text-right">
                <div class="inline-flex items-center justify-end gap-2 flex-wrap xl:flex-nowrap">
                  {@render runActions(run.runId, run.status, "sm")}
                </div>
              </TableCell>
            {/if}
          </TableRow>
        {/each}
      </TableBody>
    </Table>
  </div>

  {#if runsTotalPages > 1}
    <nav class="flex items-center justify-center gap-2 mt-6" aria-label={t("common.pagination")}>
      <Button
        size="xs"
        variant="outline"
        disabled={runsPage <= 1}
        onclick={() => (runsPage = 1)}
        aria-label={t("common.firstPage")}
      >
        <CaretLeftIcon size={14} aria-hidden="true" />
        <CaretLeftIcon size={14} class="-ml-1.5" aria-hidden="true" />
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={runsPage <= 1}
        onclick={() => (runsPage = Math.max(1, runsPage - 1))}
        aria-label={t("common.previousPage")}
      >
        <CaretLeftIcon size={14} aria-hidden="true" />
      </Button>
      <span class="text-sm text-muted-foreground">{t("common.pageOf", { page: runsPage, total: runsTotalPages })}</span>
      <Button
        size="xs"
        variant="outline"
        disabled={runsPage >= runsTotalPages}
        onclick={() => (runsPage = Math.min(runsTotalPages, runsPage + 1))}
        aria-label={t("common.nextPage")}
      >
        <CaretRightIcon size={14} aria-hidden="true" />
      </Button>
      <Button
        size="xs"
        variant="outline"
        disabled={runsPage >= runsTotalPages}
        onclick={() => (runsPage = runsTotalPages)}
        aria-label={t("common.lastPage")}
      >
        <CaretRightIcon size={14} aria-hidden="true" />
        <CaretRightIcon size={14} class="-ml-1.5" aria-hidden="true" />
      </Button>
    </nav>
  {/if}
{/if}
