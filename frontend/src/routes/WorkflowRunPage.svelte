<script lang="ts">
import HourglassIcon from "phosphor-svelte/lib/HourglassIcon";
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import PauseCircleIcon from "phosphor-svelte/lib/PauseCircleIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import StatusDot from "$lib/components/StatusDot.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "$lib/components/ui/tabs";
import { extensions } from "$lib/extensions/extensionStore";
import { t } from "$lib/i18n.svelte";
import { statusLabel } from "$lib/i18nCore";
import { identity } from "$lib/identity.svelte";
import { workflowHref } from "$lib/present/presentLinks";
import { detailPanelMode } from "$lib/ui/detailPanelMode.svelte";
import { formatTimestamp, isFinished, isRunCancellable, responseError, runDisplayStatus } from "$lib/utils";
import { type EditTarget, requestEdit } from "$lib/workflows/editIntent";
import type { RunDetail } from "$lib/workflows/runs/runDetail";
import { buildStatusMap, type GraphStepStatus } from "$lib/workflows/runs/workflowRunStatus";
import { type RunStep, workflowStore } from "$lib/workflows/runs/workflowRunStore.svelte";
import { localizeStepType } from "$lib/workflows/stepTypes";
import { PERMISSIONS } from "$shared/auth";
import CancelButton from "../components/common/CancelButton.svelte";
import DeleteButton from "../components/common/DeleteButton.svelte";
import DetailPanelModeToggle from "../components/common/DetailPanelModeToggle.svelte";
import PermissionNotice from "../components/common/PermissionNotice.svelte";
import RerunButton from "../components/common/RerunButton.svelte";
import ChatMarkdown from "../components/markdown/ChatMarkdown.svelte";
import StepPanelHeader from "../components/workflows/editor/StepPanelHeader.svelte";
import WorkflowGraph from "../components/workflows/graph/WorkflowGraph.svelte";
import HumanTaskCard from "../components/workflows/runs/HumanTaskCard.svelte";
import RunValueView from "../components/workflows/runs/RunValueView.svelte";
import SignalDeliveryForm from "../components/workflows/runs/SignalDeliveryForm.svelte";
import { navigate, route } from "../router";

type StepStatus = GraphStepStatus;

let loading = $state(true);
let error = $state<string | null>(null);
/**
 * The step shown in the panel: its slug and graph type, plus a placeholder for
 * steps the run has not recorded (skipped branches).
 */
let inspected = $state<{ slug: string; type: string; placeholder?: RunStep } | null>(null);
let stepLogs = $state<Array<{ message: string; timestamp: number }>>([]);
let loadingLogs = $state(false);
let sidebarOpen = $state(false);
/** Whether the panel shows the trigger (its payload) instead of a step. */
let inspectingTrigger = $state(false);

/** Tab of the step panel the user picked; null follows the step's status. */
let chosenTab = $state<"result" | "logs" | null>(null);

/**
 * Step results and trigger payload of the run (`?include=results`). Only the
 * run's starter and admins get them; the WebSocket events carry none, so the
 * panel loads them when it opens and again when the inspected step changes
 * status. `statuses` records the step statuses they were loaded at.
 */
let runResults = $state<{
  results: Record<string, unknown>;
  statuses: Record<string, string>;
  triggerPayload: unknown;
  hidden: boolean;
  /** The `resultsNeed` the last load answered. */
  loadedFor: string;
} | null>(null);
let resultsError = $state<string | null>(null);

/** Steps of the definition the run executes (DAG nodes as an array with slug). */
let definitionSteps = $state<Array<Record<string, unknown>>>([]);

/** Edges of the definition the run executes. */
let definitionEdges = $state<Array<{ from: string; to: string; branch?: string }>>([]);

/** Step slugs of the workflow's current definition, which the editor opens; null when it is not loaded (deleted). */
let editableSlugs = $state<string[] | null>(null);

const params = $derived(route.params as { name?: string; runId?: string });
const runId = $derived(params.runId ?? "");
const workflowName = $derived(params.name ?? "");

/** Reactive reference to the store's run state. */
const run = $derived(workflowStore.run);
/** The run's status for its dot and label in the header. */
const shownRunStatus = $derived(run ? runDisplayStatus(run.status, run.steps) : "unknown");

/**
 * The inspected step, read live from the run so status changes arriving over
 * the WebSocket update the open panel. Steps first seen via WebSocket events
 * have no type; the graph node's type fills in.
 */
const inspectedStep = $derived.by((): RunStep | null => {
  if (!inspected) return null;
  const live = run?.steps.find((s) => s.slug === inspected!.slug);
  if (live) return { ...live, type: live.type || inspected.type };
  return inspected.placeholder ?? null;
});

/** Whether the inspected step gets the result/logs tabs (it ran as a job). */
const hasTabs = $derived(
  !!inspectedStep?.jobId &&
    !inspectedStep.evaluation &&
    (inspectedStep.status === "active" || inspectedStep.status === "completed" || inspectedStep.status === "failed"),
);
/** Whether the inspected step is a human task that ended: its panel shows the task and, once answered, the answer. */
const endedTask = $derived(
  inspectedStep?.type === "humanTask" &&
    !["waiting", "pending", "active", "waiting-signal"].includes(inspectedStep.status),
);
/** Shown tab: the user's pick, else the result of a finished step and the logs of a running or failed one. */
const panelTab = $derived(chosenTab ?? (inspectedStep?.status === "completed" ? "result" : "logs"));

/**
 * What the panel needs results for: the trigger, or the inspected step at its
 * current status. Empty while nothing needing them is open.
 */
const resultsNeed = $derived(
  !sidebarOpen
    ? ""
    : inspectingTrigger
      ? "trigger"
      : (hasTabs && inspectedStep?.status !== "active") || (endedTask && inspectedStep?.status === "completed")
        ? `${inspectedStep!.slug}:${inspectedStep!.status}`
        : "",
);

let resultsRequest = 0;
$effect(() => {
  const need = resultsNeed;
  const id = runId;
  if (!need || !id) return;
  const loaded = untrack(() => runResults);
  if (loaded) {
    if (need === "trigger" || loaded.hidden) return;
    const slug = need.slice(0, need.lastIndexOf(":"));
    if (loaded.statuses[slug] === need.slice(need.lastIndexOf(":") + 1)) return;
  }
  const request = ++resultsRequest;
  resultsError = null;
  authFetch(`/ext/workflows/runs/${encodeURIComponent(id)}?include=results`)
    .then(async (res) => {
      if (request !== resultsRequest) return;
      if (!res.ok) throw new Error(await responseError(res));
      const detail = (await res.json()) as {
        steps?: Array<{ slug: string; status: string; result?: unknown }>;
        triggerPayload?: unknown;
        resultsHidden?: boolean;
      };
      if (request !== resultsRequest) return;
      const steps = detail.steps ?? [];
      runResults = {
        results: Object.fromEntries(steps.filter((st) => "result" in st).map((st) => [st.slug, st.result])),
        statuses: Object.fromEntries(steps.map((st) => [st.slug, st.status])),
        triggerPayload: detail.triggerPayload ?? null,
        hidden: detail.resultsHidden === true,
        loadedFor: need,
      };
    })
    .catch((err) => {
      if (request === resultsRequest) resultsError = err instanceof Error ? err.message : String(err);
    });
});

/** Job whose logs the panel shows, re-read whenever the step's status changes. */
const logSource = $derived(inspectedStep?.jobId ? `${inspectedStep.jobId}:${inspectedStep.status}` : "");

let logRequest = 0;
$effect(() => {
  const source = logSource;
  const jobId = source.slice(0, source.lastIndexOf(":"));
  const request = ++logRequest;
  if (!jobId) {
    loadingLogs = false;
    return;
  }
  // Keep the logs already shown while refreshing; only the first load shows the spinner.
  if (untrack(() => stepLogs.length) === 0) loadingLogs = true;
  authFetch(`/api/jobs/${jobId}/logs`)
    .then(async (res) => {
      if (request !== logRequest) return;
      if (res.ok) stepLogs = ((await res.json()).logs ?? []) as typeof stepLogs;
    })
    .catch(() => {
      /* ignore */
    })
    .finally(() => {
      if (request === logRequest) loadingLogs = false;
    });
});

/**
 * Custom step types registered by enabled extensions, derived from the
 * extension store. Passed to the graph so custom step nodes render their
 * extension-declared icon (and terminal/category styling) instead of the
 * generic gear fallback.
 */
const customStepTypes = $derived(
  $extensions
    .filter((ext) => ext.enabled && ext.ui?.stepTypes?.length)
    .flatMap((ext) => ext.ui!.stepTypes!.map(localizeStepType)),
);

/**
 * Builds a slug-to-status map from the run steps, including skipped branch detection.
 * Steps in the run get their actual status. All other steps in the definition
 * that were not executed get "skipped" (if the run is past their branch point)
 * or "waiting" (if the run hasn't reached them yet).
 */
const statusMap = $derived.by((): Record<string, StepStatus> => {
  if (!run) return {};
  return buildStatusMap(
    run.steps.map((s) => ({ slug: s.slug, status: s.status as string })),
    run.status,
    definitionSteps.map((s) => s.slug as string),
    definitionEdges,
    workflowStore.chosenBranches,
  );
});

/**
 * Loads the run detail and workflow definition.
 * @param silent - Refresh in place (after a reconnect) without the loading state.
 */
let runRequest = 0;
async function fetchRun(silent = false) {
  if (!runId) return;
  const id = runId;
  const name = workflowName;
  const request = ++runRequest;
  if (!silent) {
    loading = true;
    error = null;
  }
  // Buffer live events until the snapshot is tracked, so none are lost in between.
  workflowStore.prepare(id);
  try {
    // Fetch both run data and workflow definition in parallel
    const [runRes, defRes] = await Promise.all([
      authFetch(`/ext/workflows/runs/${id}`),
      authFetch(`/ext/workflows/${name}`),
    ]);
    // A newer request (another run opened, or a reconnect) supersedes this one.
    if (request !== runRequest) return;
    if (!runRes.ok) throw new Error(`HTTP ${runRes.status}`);
    const detail = await runRes.json();
    if (request !== runRequest) return;
    // The workflow was renamed: links from before carry its earlier name.
    if (detail.workflowName !== name) {
      navigate("/workflows/:name/runs/:runId", { params: { name: detail.workflowName, runId: id }, replace: true });
      return;
    }
    workflowStore.track(id, detail);

    // The graph shows the definition the run was started with (falls back to the run steps if unknown).
    const executed = (detail as RunDetail).definition;
    definitionSteps = Object.entries(executed?.steps ?? {}).map(([slug, s]) => ({ slug, ...s }));
    definitionEdges = executed?.edges ?? [];

    // The current definition only decides what can be opened in the editor.
    if (defRes.ok) {
      const def = await defRes.json();
      if (request !== runRequest) return;
      editableSlugs = Object.keys(def.steps ?? {});
    } else {
      editableSlugs = null;
    }
  } catch (err) {
    if (request === runRequest && !silent) error = err instanceof Error ? err.message : t("common.unknownError");
  } finally {
    if (request === runRequest) loading = false;
  }
}

function openSidebar(step: { slug: string; type: string; status?: string; jobId?: string }) {
  const found = run?.steps.find((s) => s.slug === step.slug);
  if (!found) {
    // Step exists in definition but was not executed (skipped) - just show status
    if (step.status === "skipped") {
      inspected = {
        slug: step.slug,
        type: step.type,
        placeholder: { slug: step.slug, type: step.type, status: "waiting", jobId: "" },
      };
      inspectingTrigger = false;
      stepLogs = [];
      sidebarOpen = true;
    }
    return;
  }

  // Double-clicking the same step toggles the sidebar closed
  if (!inspectingTrigger && inspected?.slug === found.slug && sidebarOpen) {
    closeSidebar();
    return;
  }

  inspectingTrigger = false;
  inspected = { slug: step.slug, type: step.type };
  stepLogs = [];
  sidebarOpen = true;
}

/** Opens the trigger panel (its payload); a second click closes it. */
function openTrigger() {
  if (inspectingTrigger && sidebarOpen) {
    closeSidebar();
    return;
  }
  inspectingTrigger = true;
  inspected = null;
  stepLogs = [];
  sidebarOpen = true;
}

/**
 * Opens the workflow editor on a step or the trigger, so a failed step can be
 * fixed without looking for it again.
 *
 * @param target - The step or trigger to select in the editor
 */
function editInEditor(target: EditTarget) {
  requestEdit(workflowName, target);
  navigate("/workflows/:name", { params: { name: workflowName } });
}

/** Whether the user may cancel, repeat and delete runs. */
const canWriteRuns = $derived(identity.can("update", "WorkflowRun"));

/** Whether the user may change the workflow. */
const canEdit = $derived(identity.can("manage", "Workflow"));

/** Whether a step still exists in the workflow and the user may change it, so the editor can open it. */
function isEditableStep(slug: string): boolean {
  return canEdit && (editableSlugs?.includes(slug) ?? false);
}

function closeSidebar() {
  sidebarOpen = false;
  // Delay clearing data so the slide-out animation can play
  setTimeout(() => {
    if (!sidebarOpen) {
      inspected = null;
      inspectingTrigger = false;
      stepLogs = [];
    }
  }, 200);
}

/** Escape dismisses the floating log panel (the docked sidebar has its own close button). */
function handleKeydown(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.defaultPrevented) return;
  if (detailPanelMode.current === "floating" && sidebarOpen) {
    e.preventDefault();
    closeSidebar();
  }
}

// Hash navigation between runs keeps this component mounted: reload whenever the run changes.
$effect(() => {
  // Track only the route params; everything fetchRun reads otherwise must not retrigger it.
  void runId;
  void workflowName;
  untrack(() => {
    sidebarOpen = false;
    inspected = null;
    inspectingTrigger = false;
    chosenTab = null;
    runResults = null;
    resultsError = null;
    stepLogs = [];
    definitionSteps = [];
    definitionEdges = [];
    editableSlugs = null;
    fetchRun();
  });
});
// Events sent while the WebSocket was down are lost: reload the run once it is back.
const unsubReconnect = onReconnect(() => fetchRun(true));
onDestroy(() => {
  unsubReconnect();
  workflowStore.untrack();
});
</script>

<svelte:window onkeydown={handleKeydown} />

{#if loading}
  <LoadingIndicator />
{:else if error}
  <div class="error-card">
    <p class="error-card-message">{t("runs.loadFailed")}</p>
    <p class="error-card-detail">{error}</p>
  </div>
{:else if run}
  <div class="flex flex-col h-[calc(100vh-8rem)] overflow-hidden">
    <PermissionNotice needs={[PERMISSIONS.WORKFLOWS_WRITE]} class="mb-4 shrink-0" />
    <div class="flex items-center justify-between mb-4 shrink-0">
      <!-- Back, workflow name and run ID share one text baseline. -->
      <div class="flex items-baseline gap-3 min-w-0">
        <Button
          size="sm"
          variant="outline"
          onclick={() => {
            navigate("/workflows/:name", {
              params: { name: `${workflowName}` },
            });
          }}
        >
          &laquo;&nbsp;{t("common.back")}
        </Button>
        <h2 class="text-lg font-semibold truncate">
          <a href={workflowHref(workflowName)}>{workflowName}</a>
        </h2>
        <span class="shrink-0 text-xs text-muted-foreground font-mono">
          {t("runs.runId", { id: run.runId.slice(0, 8) })}
        </span>
        {#if run.version != null}
          <span class="shrink-0 text-xs text-muted-foreground" title={t("runs.versionHint")}>
            {t("runs.version", { number: run.version })}
          </span>
        {/if}
        {#if run.testRun}
          <Badge variant="outline" class="shrink-0" title={t("runs.testRunHint")}>{t("runs.testRun")}</Badge>
        {/if}
      </div>
      <div class="flex items-center gap-2">
        <!-- Cancel keeps the page: the run ends failed and updates live -->
        {#if canWriteRuns && isRunCancellable(run.status)}
          <CancelButton url="/ext/workflows/runs/{run.runId}/cancel" />
        {/if}
        {#if canWriteRuns && isFinished(run.status)}
          <RerunButton
            runId={run.runId}
            onStarted={(newRunId) => {
              navigate("/workflows/:name/runs/:runId", { params: { name: workflowName, runId: newRunId } });
            }}
          />
        {/if}
        {#if canWriteRuns && isFinished(run.status)}
          <DeleteButton
            url="/ext/workflows/runs/{run.runId}"
            confirmTitle={t("runs.deleteTitle")}
            confirmMessage={t("runs.deleteConfirm", { id: run.runId.slice(0, 8) })}
            onDeleted={() => {
              navigate("/workflows/:name", { params: { name: `${workflowName}` } });
            }}
          />
        {/if}
        <span class="inline-flex items-center gap-1.5 whitespace-nowrap text-sm">
          <StatusDot status={shownRunStatus} size="md" />
          {statusLabel(shownRunStatus)}
        </span>
      </div>
    </div>

    <div class="flex justify-end mb-2 shrink-0">
      <DetailPanelModeToggle />
    </div>

    <div class="flex flex-1 min-h-0 gap-0">
      <!-- Graph area -->
      <div class="flex-1 min-w-0 overflow-auto transition-all duration-200">
        <WorkflowGraph
          steps={(definitionSteps.length > 0
            ? definitionSteps
            : run.steps.map((s) => ({
                slug: s.slug,
                type: s.type,
                status: s.status,
                jobId: s.jobId,
              }))) as Array<{ slug: string; type: string; [key: string]: unknown }>}
          edges={definitionEdges}
          trigger={run.trigger ?? undefined}
          statusMap={definitionSteps.length > 0 ? statusMap : undefined}
          {customStepTypes}
          selectedStepId={sidebarOpen && !inspectingTrigger ? inspectedStep?.slug : undefined}
          triggerSelected={sidebarOpen && inspectingTrigger}
          nodePanel={detailPanelMode.current === "floating" ? floatingLogPanel : undefined}
          onNodeClick={openSidebar}
          onTriggerClick={openTrigger}
          onPaneClick={() => {
            // The floating panel overlays the canvas, so clicking empty
            // canvas dismisses it. The docked sidebar stays open.
            if (detailPanelMode.current === "floating" && sidebarOpen) closeSidebar();
          }}
        />
      </div>

      <!-- Log sidebar (docked mode) -->
      {#if detailPanelMode.current === "sidebar"}
        <div
          class={[
            "shrink-0 overflow-hidden transition-all duration-200 ease-in-out bg-background",
            sidebarOpen ? "w-[380px]" : "w-0 border-l-0",
          ]}
        >
          {@render logPanel()}
        </div>
      {/if}
    </div>
  </div>
{/if}

<!-- Step status/log content, rendered either in the docked sidebar or in a
     floating panel anchored beneath the selected node. -->
{#snippet logPanel()}
  {#if inspectingTrigger && run}
    <div class="w-95 h-full flex flex-col">
      <StepPanelHeader
        type="trigger"
        triggerType={run.trigger?.type}
        subtitle={run.trigger?.ref}
        onEdit={canEdit && editableSlugs ? () => editInEditor({ kind: "trigger" }) : undefined}
        onclose={closeSidebar}
      />
      <div class="flex-1 overflow-y-auto min-h-0 p-4">
        <p class="text-xs font-medium text-muted-foreground mb-2">{t("runs.trigger.payload")}</p>
        {@render resultValue(runResults?.triggerPayload, t("runs.trigger.noPayload"), !!runResults)}
      </div>
    </div>
  {:else if inspectedStep && run}
    <div class="w-95 h-full flex flex-col">
      <StepPanelHeader
        type={inspectedStep.type}
        subtitle={inspectedStep.slug}
        onEdit={isEditableStep(inspectedStep.slug)
          ? () => editInEditor({ kind: "step", slug: inspectedStep!.slug })
          : undefined}
        onclose={closeSidebar}
      >
        {#snippet badge()}
          <span
            class="flex items-center gap-1.5 rounded-full bg-black/35 px-2 py-0.5 text-[11px] font-semibold text-white ring-1 ring-white/25"
          >
            <StatusDot status={inspectedStep!.status} />
            {statusLabel(inspectedStep!.status)}
          </span>
        {/snippet}
      </StepPanelHeader>

      {#if hasTabs}
        <!-- Ran as a job: result and logs side by side in tabs. -->
        <Tabs
          value={panelTab}
          onValueChange={(tab) => (chosenTab = tab as "result" | "logs")}
          class="flex flex-col flex-1 min-h-0"
        >
          <div class="shrink-0 border-b border-border px-4">
            <TabsList class="-mb-px">
              <TabsTrigger size="sm" value="result">{t("runs.tabs.result")}</TabsTrigger>
              <TabsTrigger size="sm" value="logs">
                {t("runs.tabs.logs")}
                {#if stepLogs.length > 0}
                  <span class="ml-1 text-muted-foreground">{stepLogs.length}</span>
                {/if}
              </TabsTrigger>
            </TabsList>
          </div>
          <TabsContent value="result" class="flex-1 overflow-y-auto min-h-0 p-4">
            {#if inspectedStep.status === "active"}
              {@render emptyState(HourglassIcon, t("runs.result.pending"))}
            {:else}
              {@render stepResult(inspectedStep)}
            {/if}
          </TabsContent>
          <TabsContent value="logs" class="flex-1 overflow-y-auto min-h-0 p-4"> {@render logList()} </TabsContent>
        </Tabs>
      {:else}
        <div class="flex-1 overflow-y-auto min-h-0 p-4">
          {#if inspectedStep.status === "waiting" || inspectedStep.status === "pending"}
            {@render emptyState(HourglassIcon, t("runs.waitingPrevious"))}
          {:else if inspectedStep.status === "waiting-signal"}
            <div class="flex items-center gap-2 mb-3">
              <PauseCircleIcon size={16} class="warning-text" aria-hidden="true" />
              <p class="text-sm text-muted-foreground">{t("runs.waitingSignal")}</p>
            </div>
            {#if inspectedStep.type === "humanTask"}
              {#key inspectedStep.slug}
                <HumanTaskCard runId={run.runId} stepSlug={inspectedStep.slug} />
              {/key}
            {:else if inspectedStep.waitEvent}
              <SignalDeliveryForm
                runId={run.runId}
                stepSlug={inspectedStep.slug}
                event={inspectedStep.waitEvent}
                inputSchema={inspectedStep.waitInputSchema}
              />
            {/if}
          {:else if endedTask}
            {#if inspectedStep.error}
              {@render stepError(inspectedStep.error)}
            {/if}
            {#if inspectedStep.status === "completed"}
              <p class="text-xs font-medium text-muted-foreground mb-2">{t("runs.tabs.result")}</p>
              {@render stepResult(inspectedStep)}
            {/if}
            {#key `${inspectedStep.slug}:${inspectedStep.status}`}
              <HumanTaskCard runId={run.runId} stepSlug={inspectedStep.slug} />
            {/key}
          {:else if inspectedStep.error}
            {@render stepError(inspectedStep.error)}
          {:else if inspectedStep.evaluation}
            {const evaluation = $derived(inspectedStep.evaluation)}
            <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs">
              <dt class="text-muted-foreground">{t("runs.evaluation.expression")}</dt>
              <dd class="font-mono break-all">{evaluation.expression}</dd>
              {#if evaluation.value !== undefined}
                <dt class="text-muted-foreground">{t("runs.evaluation.value")}</dt>
                <dd class="font-mono break-all">
                  {#if evaluation.value === null}
                    <span class="italic text-muted-foreground">{t("runs.evaluation.unresolved")}</span>
                  {:else}
                    {JSON.stringify(evaluation.value)}
                  {/if}
                </dd>
              {/if}
              {#if evaluation.operator}
                <dt class="text-muted-foreground">{t("runs.evaluation.comparison")}</dt>
                <dd class="font-mono break-all">{evaluation.operator} {JSON.stringify(evaluation.operand)}</dd>
              {/if}
              <dt class="text-muted-foreground">{t("runs.evaluation.branch")}</dt>
              <dd class="font-mono font-medium">
                {evaluation.fallback ? t("runs.evaluation.fallback", { branch: evaluation.branch }) : evaluation.branch}
              </dd>
            </dl>
          {:else}
            {@render logList()}
          {/if}
        </div>
      {/if}
    </div>
  {/if}
{/snippet}

<!-- The result of a finished step, once it is loaded for the step's current status. -->
{#snippet stepResult(step: RunStep)}
  {@render resultValue(
    runResults?.results[step.slug],
    t("runs.result.none"),
    !!runResults &&
      (runResults.hidden || runResults.statuses[step.slug] === step.status || runResults.loadedFor === resultsNeed),
  )}
{/snippet}

<!-- A run value (step result or trigger payload) with its loading and access states. -->
{#snippet resultValue(value: unknown, emptyLabel: string, ready: boolean)}
  {#if resultsError && !ready}
    {@render stepError(t("runs.result.loadFailed", { error: resultsError }))}
  {:else if !ready}
    <p class="text-sm text-muted-foreground">{t("runs.result.loading")}</p>
  {:else}
    <RunValueView {value} hidden={runResults?.hidden} {emptyLabel} />
  {/if}
{/snippet}

<!-- The red error box of a failed step. -->
{#snippet stepError(message: string)}
  <p class="text-xs font-medium text-muted-foreground mb-1">{t("runs.stepError")}</p>
  <div class="text-xs font-mono whitespace-pre-wrap wrap-break-word rounded bg-destructive/10 text-destructive p-2">
    {message}
  </div>
{/snippet}

<!-- The step's job logs. -->
{#snippet logList()}
  {#if loadingLogs}
    <p class="text-sm text-muted-foreground">{t("jobs.loadingLogs")}</p>
  {:else if stepLogs.length === 0}
    {@render emptyState(InfoIcon, t("runs.noLogs"))}
  {:else}
    <div class="space-y-1">
      {#each stepLogs as log}
        <div class="flex flex-col gap-0.5 text-xs font-mono bg-muted p-2 rounded">
          {#if log.timestamp}
            <span class="text-muted-foreground">{formatTimestamp(log.timestamp)}</span>
          {/if}
          <div class="whitespace-pre-wrap wrap-break-word"><ChatMarkdown content={log.message} /></div>
        </div>
      {/each}
    </div>
  {/if}
{/snippet}

<!-- Centered placeholder for a step panel without content. -->
{#snippet emptyState(Icon: typeof InfoIcon, message: string)}
  <div class="flex h-full min-h-32 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
    <Icon size={28} weight="duotone" class="opacity-70" aria-hidden="true" />
    <p class="text-sm">{message}</p>
  </div>
{/snippet}

{#snippet floatingLogPanel()}
  <div class="h-112 max-h-[60vh] overflow-hidden rounded-lg border border-border bg-background shadow-xl">
    {@render logPanel()}
  </div>
{/snippet}
