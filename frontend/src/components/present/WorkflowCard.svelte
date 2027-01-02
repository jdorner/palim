<script lang="ts">
import FlowArrowIcon from "phosphor-svelte/lib/FlowArrowIcon";
import PlayIcon from "phosphor-svelte/lib/PlayIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import StatusDot from "$lib/components/StatusDot.svelte";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Button } from "$lib/components/ui/button";
import { extensions } from "$lib/extensions/extensionStore";
import { t } from "$lib/i18n.svelte";
import { statusLabel } from "$lib/i18nCore";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { runHref, workflowHref } from "$lib/present/presentLinks";
import { toast } from "$lib/toast.svelte";
import { formatTimestamp, runDisplayStatus } from "$lib/utils";
import { startWorkflowRun } from "$lib/workflows/runs/workflowRunStart";
import { workflowStore } from "$lib/workflows/runs/workflowRunStore.svelte";
import { localizeStepType } from "$lib/workflows/stepTypes";
import { approveWorkflow, discardWorkflowChange } from "$lib/workflows/workflowApproval";
import {
  applyWorkflowEvent,
  normalizeWorkflow,
  type WorkflowDetail,
  warningsBySlug,
} from "$lib/workflows/workflowDetail";
import { fetchWorkflow } from "$lib/workflows/workflowFetch";
import WorkflowApprovalBanner from "../workflows/editor/WorkflowApprovalBanner.svelte";
import WorkflowWarningsBanner from "../workflows/editor/WorkflowWarningsBanner.svelte";
import WorkflowGraph from "../workflows/graph/WorkflowGraph.svelte";
import RunWithPayloadDialog from "../workflows/runs/RunWithPayloadDialog.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a workflow (DESIGN.md §5.11): graph preview, warnings and the
 * last run, loaded live with the viewer's permissions. A new workflow or a
 * change can be approved or discarded; an approved workflow can be run (after a confirmation, or the payload
 * dialog when its trigger declares a payload). A started run shows up as the
 * last run.
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

const name = $derived(entry.ref);

let workflow = $state<WorkflowDetail | null>(null);
let loading = $state(true);
let gone = $state(false);
let loadError = $state<string | null>(null);

let deciding = $state(false);
let starting = $state(false);
let confirmingRun = $state(false);
let payloadDialogOpen = $state(false);

/** Custom step types of enabled extensions, so their nodes get their icons. */
const customStepTypes = $derived(
  $extensions
    .filter((ext) => ext.enabled && ext.ui?.stepTypes?.length)
    .flatMap((ext) => ext.ui!.stepTypes!.map(localizeStepType)),
);

const errorSlugs = $derived(warningsBySlug(workflow?.warnings ?? []));
const lastRun = $derived(workflow?.runs[0]);
const hasPayload = $derived(workflow?.asksForPayload === true);

let request = 0;
/**
 * Loads the workflow.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const current = name;
  const id = ++request;
  if (!silent) loading = true;
  try {
    const result = await fetchWorkflow(authFetch, current);
    if (id !== request) return;
    if (result.kind === "gone") {
      gone = true;
      return;
    }
    if (result.kind === "error") throw new Error(result.error);
    const loaded = normalizeWorkflow(result.workflow);
    workflow = loaded;
    gone = false;
    loadError = null;
  } catch (err) {
    if (id === request && !silent) loadError = err instanceof Error ? err.message : String(err);
  } finally {
    if (id === request) loading = false;
  }
}

$effect(() => {
  void name;
  // Only the ref triggers a load; the state load() reads must not.
  untrack(() => load());
});

const unsubscribe = workflowStore.subscribe((msg) => {
  if (msg.type === "workflow_reload") {
    load(true);
  } else if (msg.type === "workflow_deleted") {
    if (msg.workflowName === name) gone = true;
  } else if (workflow) {
    workflow = applyWorkflowEvent(workflow, msg, name);
  }
});
// Events sent while the WebSocket was down are lost: reload once it is back.
const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  unsubscribe();
  unsubReconnect();
});

/**
 * Approves the shown definition.
 *
 * @param autoStart - `true` also turns automatic starts on
 */
async function approve(autoStart?: true) {
  if (!workflow || deciding) return;
  const wf = workflow;
  deciding = true;
  try {
    const result = await approveWorkflow(authFetch, wf.name, wf.approval.hash, autoStart);
    if (result.ok) note(autoStart ? "activate" : "approve");
    else toast.error(t("workflows.approveFailed", { name: wf.name, error: result.error }));
    await load(true);
  } finally {
    deciding = false;
  }
}

/** Discards the shown change. */
async function discard() {
  if (!workflow || deciding) return;
  const wf = workflow;
  deciding = true;
  try {
    const result = await discardWorkflowChange(authFetch, wf.name, wf.approval.hash);
    if (result.ok) note("discard");
    else toast.error(t("workflows.discardChangeFailed", { name: wf.name, error: result.error }));
    await load(true);
  } finally {
    deciding = false;
  }
}

/**
 * Starts a run. The new run appears as the last run through its
 * `workflow_started` event.
 *
 * @param payload - The trigger payload, or undefined for a plain run
 */
async function run(payload?: unknown) {
  if (!workflow || starting) return;
  const workflowName = workflow.name;
  starting = true;
  try {
    const result = await startWorkflowRun(authFetch, workflowName, payload);
    if (result.ok) note("run");
    else toast.error(t("workflows.runStartFailed", { name: workflowName, error: result.error }));
  } finally {
    starting = false;
  }
}
</script>

<PresentCard
  title={workflow?.name ?? name}
  summary={entry.summary}
  icon={FlowArrowIcon}
  href={workflowHref(name)}
  loading={loading && !workflow}
  {gone}
>
  {#if loadError && !workflow}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if workflow}
    <div class="space-y-3">
      {#if workflow.description}
        <p class="text-muted-foreground line-clamp-2">{workflow.description}</p>
      {/if}
      {#if workflow.approval.state !== "approved"}
        <WorkflowApprovalBanner
          name={workflow.name}
          approval={workflow.approval}
          autoStart={workflow.autoStart}
          canDecide={identity.can("manage", "Workflow")}
          busy={deciding}
          onApprove={approve}
          onDiscard={discard}
        />
      {/if}
      <div class="h-56">
        <WorkflowGraph
          preview
          steps={workflow.steps.map((s) => ({ ...s, status: "waiting" as const }))}
          edges={workflow.edges}
          trigger={workflow.trigger}
          {customStepTypes}
          {errorSlugs}
          triggerErrors={errorSlugs.get("__trigger__") ?? []}
        />
      </div>
      <WorkflowWarningsBanner warnings={workflow.warnings} />
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div class="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
          {#if lastRun}
            {const shown = $derived(runDisplayStatus(lastRun.status, lastRun.steps))}
            <span>{t("chat.present.workflow.lastRun")}:</span>
            <StatusDot status={shown} />
            <span>{statusLabel(shown)}</span>
            <span>· {formatTimestamp(lastRun.startedAt)}</span>
            <a class="underline" href={runHref(workflow.name, lastRun.runId)}>{t("chat.present.workflow.openRun")}</a>
          {:else}
            <span>{t("chat.present.workflow.noRuns")}</span>
          {/if}
        </div>
        {#if identity.can("create", "WorkflowRun")}
          <Button
            size="sm"
            variant={workflow.approval.state === "approved" ? "default" : "outline"}
            disabled={starting || workflow.approval.state === "none"}
            title={workflow.approval.state === "none" ? t("workflows.runNeedsApproval") : undefined}
            onclick={() => {
              if (hasPayload) payloadDialogOpen = true;
              else confirmingRun = true;
            }}
          >
            <PlayIcon size={14} class="mr-1" aria-hidden="true" />
            {starting ? t("workflows.runStarting") : hasPayload ? t("workflows.runWithPayload") : t("workflows.run")}
          </Button>
        {:else}
          <span class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</span>
        {/if}
      </div>
    </div>

    <AlertDialog
      open={confirmingRun}
      title={t("chat.present.workflow.runConfirmTitle", { name: workflow.name })}
      description={t("chat.present.workflow.runConfirmMessage")}
      confirmLabel={t("workflows.run")}
      cancelLabel={t("common.cancel")}
      confirmVariant="default"
      onConfirm={() => {
        confirmingRun = false;
        run();
      }}
      onCancel={() => {
        confirmingRun = false;
      }}
    />
    <RunWithPayloadDialog
      open={payloadDialogOpen}
      workflowName={workflow.name}
      triggerSchema={workflow.outputSchemas?.trigger}
      runs={workflow.runs}
      onRun={(payload) => {
        payloadDialogOpen = false;
        run(payload);
      }}
      onClose={() => {
        payloadDialogOpen = false;
      }}
    />
  {/if}
</PresentCard>
