<script lang="ts">
import PauseCircleIcon from "phosphor-svelte/lib/PauseCircleIcon";
import PlayCircleIcon from "phosphor-svelte/lib/PlayCircleIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import StatusDot from "$lib/components/StatusDot.svelte";
import { Button } from "$lib/components/ui/button";
import { extensions } from "$lib/extensions/extensionStore";
import { t } from "$lib/i18n.svelte";
import { statusLabel } from "$lib/i18nCore";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { parseRunRef, runHref, workflowHref } from "$lib/present/presentLinks";
import { finalResults, type LoadedRun, loadRun } from "$lib/present/runCard";
import { isFinished, isRunCancellable, runDisplayStatus } from "$lib/utils";
import { applyRunEvent, type RunState } from "$lib/workflows/runs/runDetail";
import { buildStatusMap } from "$lib/workflows/runs/workflowRunStatus";
import { workflowStore } from "$lib/workflows/runs/workflowRunStore.svelte";
import { localizeStepType } from "$lib/workflows/stepTypes";
import type { WebSocketMessage } from "$shared/websocket";
import CancelButton from "../common/CancelButton.svelte";
import RerunButton from "../common/RerunButton.svelte";
import WorkflowGraph from "../workflows/graph/WorkflowGraph.svelte";
import HumanTaskCard from "../workflows/runs/HumanTaskCard.svelte";
import RunValueView from "../workflows/runs/RunValueView.svelte";
import SignalDeliveryForm from "../workflows/runs/SignalDeliveryForm.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a workflow run (DESIGN.md §5.11): live status on the graph,
 * the failure reason, the results of the last steps once it finished, and a
 * form for each step waiting on a signal or a human task. A running run can
 * be cancelled, a finished one run again.
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

const ref = $derived(parseRunRef(entry.ref));
/**
 * The run ID as a string of its own: `ref` is a new object on every parse, and
 * a card in a streaming message gets a new `entry` on every delta, so an
 * effect on `ref` would reload the run once per token.
 */
const runId = $derived(ref.runId);

let loaded = $state<Omit<LoadedRun, "detail"> | null>(null);
let runState = $state<RunState | null>(null);
let loading = $state(true);
let gone = $state(false);
let loadError = $state<string | null>(null);
/** The run started from this card with "Run again". */
let rerunId = $state<string | null>(null);

/** Events that arrived while the run was loading, replayed onto the loaded snapshot. */
let pending: WebSocketMessage[] = [];
let inFlight = false;

const canWrite = $derived(identity.can("update", "WorkflowRun"));
const run = $derived(runState?.run ?? null);
const workflowName = $derived(run?.workflowName ?? ref.workflowName);
const shownStatus = $derived(run ? runDisplayStatus(run.status, run.steps) : "unknown");
const definition = $derived(loaded?.definition ?? null);

/** Custom step types of enabled extensions, so their nodes get their icons. */
const customStepTypes = $derived(
  $extensions
    .filter((ext) => ext.enabled && ext.ui?.stepTypes?.length)
    .flatMap((ext) => ext.ui!.stepTypes!.map(localizeStepType)),
);

const graphSteps = $derived(
  definition ? Object.entries(definition.steps).map(([slug, s]) => ({ ...s, slug, type: s.type ?? "" })) : [],
);

const statusMap = $derived(
  run && definition
    ? buildStatusMap(
        run.steps.map((s) => ({ slug: s.slug, status: s.status as string })),
        run.status,
        Object.keys(definition.steps),
        definition.edges,
        runState!.chosenBranches,
      )
    : {},
);

/** Steps waiting on a signal or a human task; the type comes from the definition (live events may lack it). */
const waitingSteps = $derived(
  (run?.steps ?? [])
    .filter((s) => s.status === "waiting-signal")
    .map((s) => ({ ...s, type: definition?.steps[s.slug]?.type ?? s.type })),
);

/** Why the run failed: the run's reason, else the error of a step that failed inline. */
const failure = $derived(
  run?.status === "failed" ? (run.failureReason ?? run.steps.find((s) => s.error)?.error ?? null) : null,
);

const results = $derived(
  run && isFinished(run.status) && definition && loaded?.results ? finalResults(definition, loaded.results) : [],
);

let request = 0;
/** Set once the card is destroyed: a load still in flight must not start another. */
let destroyed = false;
/**
 * Loads the run with its results, and its workflow.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  if (destroyed) return;
  const id = ++request;
  if (!silent) loading = true;
  pending = [];
  inFlight = true;
  const result = await loadRun(authFetch, runId);
  if (destroyed || id !== request) return;
  inFlight = false;
  loading = false;
  if (result.kind === "gone") {
    gone = true;
    return;
  }
  if (result.kind === "error") {
    if (!silent) loadError = result.error;
    return;
  }
  const { detail, ...rest } = result.run;
  let state: RunState = { run: detail, chosenBranches: detail.chosenBranches ?? {} };
  for (const message of pending) state = applyRunEvent(state, message);
  pending = [];
  loaded = rest;
  runState = state;
  gone = false;
  loadError = null;
  // A run that finished between its snapshot and now gets its last results on one more load.
  if (!isFinished(detail.status) && isFinished(state.run.status) && !result.run.resultsHidden) load(true);
}

$effect(() => {
  void runId;
  // Only the ref triggers a load; the state load() reads must not.
  untrack(() => load());
});

const unsubscribe = workflowStore.subscribe((msg) => {
  if (!("workflowRunId" in msg) || msg.workflowRunId !== runId) return;
  if (msg.type === "workflow_run_removed") {
    gone = true;
    return;
  }
  if (inFlight) pending.push(msg);
  if (!runState) return;
  const wasFinished = isFinished(runState.run.status);
  runState = applyRunEvent(runState, msg);
  // Results and the failure reason come only with the run detail.
  if (!wasFinished && isFinished(runState.run.status)) load(true);
});
// Events sent while the WebSocket was down are lost: reload once it is back.
const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  destroyed = true;
  unsubscribe();
  unsubReconnect();
});
</script>

<PresentCard
  title={workflowName ? `${workflowName} · ${runId.slice(0, 8)}` : runId}
  summary={entry.summary}
  icon={PlayCircleIcon}
  href={workflowName ? runHref(workflowName, runId) : undefined}
  loading={loading && !run}
  {gone}
  parent={ref.workflowName ? { href: workflowHref(ref.workflowName), label: ref.workflowName } : undefined}
>
  {#if loadError && !run}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if run}
    <div class="space-y-3">
      {#if definition}
        <div class="h-56">
          <WorkflowGraph
            preview
            steps={graphSteps}
            edges={definition.edges}
            trigger={run.trigger ?? undefined}
            {statusMap}
            {customStepTypes}
          />
        </div>
      {/if}

      {#if failure}
        <div
          class="text-xs font-mono whitespace-pre-wrap wrap-break-word rounded bg-destructive/10 text-destructive p-2"
          role="alert"
        >
          {failure}
        </div>
      {/if}

      {#each waitingSteps as step (step.slug)}
        <div class="space-y-2 rounded-md border p-3">
          <div class="flex items-center gap-2">
            <PauseCircleIcon size={16} class="warning-text" aria-hidden="true" />
            <p class="text-sm text-muted-foreground">
              {t("chat.present.run.waitingAt", { step: step.slug })}
            </p>
          </div>
          {#if step.type === "humanTask"}
            <HumanTaskCard runId={run.runId} stepSlug={step.slug} onCancelled={() => note("cancel-task")} />
          {:else if step.waitEvent}
            <SignalDeliveryForm
              runId={run.runId}
              stepSlug={step.slug}
              event={step.waitEvent}
              inputSchema={step.waitInputSchema}
              onDelivered={() => note("signal")}
            />
          {/if}
        </div>
      {/each}

      {#if loaded?.resultsHidden && isFinished(run.status)}
        <RunValueView value={null} hidden emptyLabel="" />
      {:else}
        {#each results as [slug, value] (slug)}
          <div class="space-y-1">
            <p class="text-xs font-medium text-muted-foreground">{t("chat.present.run.result", { step: slug })}</p>
            <RunValueView {value} emptyLabel={t("runs.result.none")} />
          </div>
        {/each}
      {/if}

      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span class="inline-flex flex-1 items-center gap-1.5 whitespace-nowrap text-sm">
          <StatusDot status={shownStatus} size="md" />
          {statusLabel(shownStatus)}
        </span>
        {#if rerunId && workflowName}
          <span class="text-xs text-muted-foreground">
            {t("chat.present.run.rerunStarted")} ·
            <a class="underline" href={runHref(workflowName, rerunId)}>{t("chat.present.run.openNewRun")}</a>
          </span>
        {/if}
        {#if canWrite && isRunCancellable(run.status)}
          <CancelButton
            url="/ext/workflows/runs/{encodeURIComponent(run.runId)}/cancel"
            onCancelled={() => note("cancel")}
          />
        {/if}
        {#if canWrite && isFinished(run.status)}
          <RerunButton
            runId={run.runId}
            onStarted={(newRunId) => {
              rerunId = newRunId;
              note("rerun");
            }}
          />
        {/if}
      </div>
    </div>
  {/if}
</PresentCard>
