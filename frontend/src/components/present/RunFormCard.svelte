<script lang="ts">
import PlayIcon from "phosphor-svelte/lib/PlayIcon";
import RocketLaunchIcon from "phosphor-svelte/lib/RocketLaunchIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { Textarea } from "$lib/components/ui/textarea";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { runHref, workflowHref } from "$lib/present/presentLinks";
import { initialPayload } from "$lib/present/triggerCards";
import { parsePayloadText } from "$lib/schema/payloadSkeleton";
import { buildInitialValues, getProperties } from "$lib/schema/schemaForm";
import { toast } from "$lib/toast.svelte";
import { startWorkflowRun } from "$lib/workflows/runs/workflowRunStart";
import { workflowStore } from "$lib/workflows/runs/workflowRunStore.svelte";
import { normalizeWorkflow, type WorkflowDetail } from "$lib/workflows/workflowDetail";
import { fetchWorkflow } from "$lib/workflows/workflowFetch";
import StepConfigForm from "../forms/StepConfigForm.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card that starts a workflow with a payload (DESIGN.md §5.11). The form
 * is built from the trigger's `outputSchema` and prefilled with the agent's
 * proposed values; without a declared schema it is a JSON field. The user
 * checks the values and starts the run, which is then linked in the card.
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

const name = $derived(entry.ref);

let workflow = $state<WorkflowDetail | null>(null);
let loading = $state(true);
let gone = $state(false);
let loadError = $state<string | null>(null);

let formValues = $state<Record<string, unknown>>({});
let rawJson = $state("{}");
let invalidJson = $state(false);
let starting = $state(false);
let startedRunIds = $state<string[]>([]);

const canRun = $derived(identity.can("create", "WorkflowRun"));
const uid = $props.id();

/** The trigger's declared payload as JSON Schema, when it has fields; else the JSON field is used. */
const payloadSchema = $derived.by(() => {
  const schema = workflow?.trigger.outputSchema ? workflow.outputSchemas?.trigger : null;
  return schema && Object.keys(getProperties(schema)).length > 0 ? schema : null;
});

/** Fills the form from the proposal over the schema's skeleton. */
function resetForm(wf: WorkflowDetail) {
  const start = initialPayload(wf.trigger.outputSchema, entry.data);
  const schema = wf.trigger.outputSchema ? wf.outputSchemas?.trigger : null;
  formValues = schema ? buildInitialValues(schema, start) : start;
  rawJson = JSON.stringify(start, null, 2);
  invalidJson = false;
}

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
    const first = workflow === null;
    workflow = loaded;
    gone = false;
    loadError = null;
    if (first) resetForm(loaded);
  } catch (err) {
    if (id === request && !silent) loadError = err instanceof Error ? err.message : String(err);
  } finally {
    if (id === request) loading = false;
  }
}

$effect(() => {
  void name;
  untrack(() => load());
});

const unsubscribe = workflowStore.subscribe((msg) => {
  if (msg.type === "workflow_reload") load(true);
  else if (msg.type === "workflow_deleted" && msg.workflowName === name) gone = true;
});
const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  unsubscribe();
  unsubReconnect();
});

/** Starts the run with the form's payload. */
async function run() {
  if (!workflow || starting) return;
  let payload: unknown = formValues;
  if (!payloadSchema) {
    const parsed = parsePayloadText(rawJson);
    if (!parsed.ok) {
      invalidJson = true;
      return;
    }
    payload = parsed.value;
  }
  const workflowName = workflow.name;
  starting = true;
  try {
    const result = await startWorkflowRun(authFetch, workflowName, payload);
    if (result.ok) {
      startedRunIds = [result.runId, ...startedRunIds];
      note("run");
    } else toast.error(t("workflows.runStartFailed", { name: workflowName, error: result.error }));
  } finally {
    starting = false;
  }
}
</script>

<PresentCard
  title={workflow?.name ?? name}
  summary={entry.summary}
  icon={RocketLaunchIcon}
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
      {#if payloadSchema}
        <StepConfigForm
          schema={payloadSchema}
          values={formValues}
          idPrefix="{uid}-"
          readonly={!canRun || starting}
          onchange={(values) => {
            formValues = values;
          }}
        />
      {:else}
        <div class="space-y-1">
          <label class="text-xs font-medium text-muted-foreground" for="{uid}-payload">
            {t("workflows.payloadLabel")}
          </label>
          <Textarea
            id="{uid}-payload"
            class="font-mono leading-relaxed min-h-24"
            rows={6}
            spellcheck="false"
            aria-invalid={invalidJson}
            disabled={!canRun || starting}
            bind:value={rawJson}
            oninput={() => {
              invalidJson = false;
            }}
            size="sm"
          />
          {#if invalidJson}
            <p class="text-xs text-destructive">{t("workflows.payloadInvalid")}</p>
          {/if}
        </div>
      {/if}
      {#if workflow.approval.state !== "approved"}
        <p class="text-xs warning-text">
          {workflow.approval.state === "none"
            ? t("chat.present.runForm.notApproved")
            : t("chat.present.runForm.pending", { number: workflow.approval.version ?? "" })}
          <a class="underline" href={workflowHref(workflow.name)}>{t("chat.present.runForm.openWorkflow")}</a>
        </p>
      {/if}
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          {#if startedRunIds.length > 0}
            <span>{t("chat.present.runForm.started")}</span>
            {#each startedRunIds as runId (runId)}
              <a class="underline font-mono" href={runHref(workflow.name, runId)}>{runId.slice(0, 8)}</a>
            {/each}
          {/if}
        </div>
        {#if canRun}
          <Button size="sm" disabled={starting || workflow.approval.state === "none"} onclick={run}>
            <PlayIcon size={14} class="mr-1" aria-hidden="true" />
            {starting ? t("workflows.runStarting") : t("workflows.run")}
          </Button>
        {:else}
          <span class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</span>
        {/if}
      </div>
    </div>
  {/if}
</PresentCard>
