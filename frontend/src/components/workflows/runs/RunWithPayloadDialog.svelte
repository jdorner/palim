<script lang="ts">
import PlayIcon from "phosphor-svelte/lib/PlayIcon";
import { untrack } from "svelte";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { Dialog } from "$lib/components/ui/dialog";
import { NativeSelect } from "$lib/components/ui/native-select";
import { Textarea } from "$lib/components/ui/textarea";
/**
 * Dialog that starts a workflow run with a JSON payload. Prefilled with the
 * payload the user last started this workflow with, else a skeleton of the
 * trigger's payload schema; the payload of an earlier run or the skeleton can
 * be taken over from a select. Invalid JSON is rejected here.
 */
import { t } from "$lib/i18n.svelte";
import { statusLabel } from "$lib/i18nCore";
import { identity } from "$lib/identity.svelte";
import { parsePayloadText, payloadSkeletonFromSchema } from "$lib/schema/payloadSkeleton";
import { formatTimestamp } from "$lib/utils";
import { fetchRunPayload, loadLastPayload, saveLastPayload } from "$lib/workflows/runs/runPayload";
import type { OutputSchema } from "$shared/workflows";

/** An earlier run offered as a payload source. */
interface RunOption {
  runId: string;
  status: string;
  startedAt: number;
}

interface Props {
  /** Whether the dialog is open. */
  open: boolean;
  /** The workflow to run (key of the remembered payload, source of earlier runs). */
  workflowName: string;
  /**
   * The trigger's payload schema as the workflow analysis resolves it (a
   * declared `outputSchema`, or the trigger type's own), when one is known.
   */
  triggerSchema?: OutputSchema | null;
  /** The workflow's recent runs, when the page has them; otherwise the dialog loads them. */
  runs?: RunOption[];
  /** Starts the run with the parsed payload. */
  onRun: (payload: unknown) => void;
  /** Closes the dialog without running. */
  onClose: () => void;
}

let { open, workflowName, triggerSchema, runs, onRun, onClose }: Props = $props();

/** Earlier runs listed in the select. */
const RUN_OPTIONS_LIMIT = 10;

let text = $state("");
let invalid = $state(false);
/** The payload remembered when the dialog opened. */
let lastPayload = $state<string | null>(null);
/** Runs the dialog loaded itself (no `runs` prop). */
let loadedRuns = $state<RunOption[]>([]);
let loadingRun = $state(false);
let sourceError = $state<string | null>(null);

const runOptions = $derived((runs ?? loadedRuns).slice(0, RUN_OPTIONS_LIMIT));

// Refill each time the dialog opens. Only `open` is tracked: the page
// reassigns its workflow on every run event, and re-running on that would
// replace what the user has typed.
$effect(() => {
  if (!open) return;
  untrack(() => {
    lastPayload = loadLastPayload(localStorage, identity.user?.id, workflowName);
    text = lastPayload ?? skeletonText();
    invalid = false;
    sourceError = null;
    loadingRun = false;
    if (!runs) void loadRuns(workflowName);
  });
});

/** The schema skeleton as JSON text. */
function skeletonText(): string {
  return JSON.stringify(payloadSkeletonFromSchema(triggerSchema), null, 2);
}

let runsRequest = 0;
/**
 * Loads the workflow's recent runs for the select. Best effort: on failure
 * the select offers only the skeleton and the last payload.
 *
 * @param name - Workflow name
 */
async function loadRuns(name: string) {
  const request = ++runsRequest;
  loadedRuns = [];
  try {
    const res = await authFetch(`/ext/workflows/${encodeURIComponent(name)}`);
    if (!res.ok || request !== runsRequest) return;
    const detail = (await res.json()) as { runs?: RunOption[] };
    if (request === runsRequest) loadedRuns = detail.runs ?? [];
  } catch {
    /* the select still offers the skeleton */
  }
}

let payloadRequest = 0;
/**
 * Replaces the text with the picked source: the schema skeleton, the last
 * payload, or an earlier run's payload.
 *
 * @param value - The select's value (`skeleton`, `last` or `run:<id>`)
 */
async function applySource(value: string) {
  sourceError = null;
  const request = ++payloadRequest;
  loadingRun = false;
  if (value === "skeleton") {
    setText(skeletonText());
  } else if (value === "last" && lastPayload !== null) {
    setText(lastPayload);
  } else if (value.startsWith("run:")) {
    loadingRun = true;
    const result = await fetchRunPayload(authFetch, value.slice("run:".length));
    if (request !== payloadRequest) return;
    loadingRun = false;
    if (result.ok) setText(JSON.stringify(result.payload, null, 2));
    else if (result.reason === "hidden") sourceError = t("runs.value.hidden");
    else sourceError = t("workflows.payloadRunFailed", { error: result.error });
  }
}

/** Puts a payload into the editor. */
function setText(next: string) {
  text = next;
  invalid = false;
}

function submit() {
  const parsed = parsePayloadText(text);
  if (!parsed.ok) {
    invalid = true;
    return;
  }
  saveLastPayload(localStorage, identity.user?.id, workflowName, parsed.value);
  onRun(parsed.value);
}
</script>

<Dialog {open} title={t("workflows.runWithPayload")} class="max-w-lg" {onClose} onSave={submit}>
  <div class="space-y-1">
    <div class="flex items-center justify-between gap-3">
      <label class="text-xs font-medium text-muted-foreground" for="run-payload">{t("workflows.payloadLabel")}</label>
      <NativeSelect
        size="sm"
        class="w-auto max-w-64"
        aria-label={t("workflows.payloadFrom")}
        disabled={loadingRun}
        value=""
        onchange={(e) => {
          const select = e.currentTarget as HTMLSelectElement;
          const value = select.value;
          // Back to the prompt, so the same source can be picked again.
          select.value = "";
          void applySource(value);
        }}
      >
        <option value="" disabled>{loadingRun ? t("workflows.payloadLoading") : t("workflows.payloadFrom")}</option>
        {#if triggerSchema}
          <option value="skeleton">{t("workflows.payloadFromSkeleton")}</option>
        {/if}
        {#if lastPayload !== null}
          <option value="last">{t("workflows.payloadFromLast")}</option>
        {/if}
        {#if runOptions.length > 0}
          <optgroup label={t("workflows.payloadFromRuns")}>
            {#each runOptions as run (run.runId)}
              <option value="run:{run.runId}">
                {t("workflows.payloadFromRun", {
                  id: run.runId.slice(0, 8),
                  time: formatTimestamp(run.startedAt),
                  status: statusLabel(run.status),
                })}
              </option>
            {/each}
          </optgroup>
        {/if}
      </NativeSelect>
    </div>
    <Textarea
      id="run-payload"
      class="font-mono leading-relaxed min-h-40"
      rows={10}
      spellcheck="false"
      aria-invalid={invalid}
      bind:value={text}
      oninput={() => {
        invalid = false;
      }}
      size="sm"
    />
    {#if sourceError}
      <p class="text-xs text-destructive">{sourceError}</p>
    {:else if invalid}
      <p class="text-xs text-destructive">{t("workflows.payloadInvalid")}</p>
    {:else}
      <p class="text-xs text-muted-foreground">{t("workflows.payloadHint")}</p>
    {/if}
  </div>
  {#snippet footer()}
    <Button size="sm" variant="outline" onclick={onClose}>{t("common.cancel")}</Button>
    <Button size="sm" variant="default" onclick={submit}>
      <PlayIcon size={14} class="mr-1.5" aria-hidden="true" />
      {t("workflows.runWorkflow")}
    </Button>
  {/snippet}
</Dialog>
