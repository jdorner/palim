<script lang="ts">
import ClockIcon from "phosphor-svelte/lib/ClockIcon";
import PlayIcon from "phosphor-svelte/lib/PlayIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect, schedules } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { proposalString } from "$lib/present/setupCards";
import {
  type IntervalUnit,
  joinInterval,
  previewQuery,
  proposalNumber,
  splitInterval,
} from "$lib/present/triggerCards";
import { toast } from "$lib/toast.svelte";
import { formatTimestamp, responseError } from "$lib/utils";
import { formatRepeat } from "$lib/workflows/scheduleRepeat";
import type { ScheduleEntry } from "$shared/schedules";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a schedule (DESIGN.md §5.11). An existing schedule shows its
 * repeat, next run and run count, and can be run now after a confirmation. A
 * missing one shows a form prefilled from the proposal (cron pattern with
 * timezone, or an interval) with a preview of the next runs, and "Create".
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

/** Runs listed in the preview. */
const PREVIEW_COUNT = 3;

const id = $derived(entry.ref);

let schedule = $state<ScheduleEntry | null>(null);
let loading = $state(true);
let loaded = $state(false);
let loadError = $state<string | null>(null);

let formName = $state("");
let formDescription = $state("");
let formMode = $state<"cron" | "interval">("cron");
let formPattern = $state("");
let formTz = $state("");
let formAmount = $state(15);
let formUnit = $state<IntervalUnit>("min");
let formLimit = $state<number | undefined>(undefined);
let saving = $state(false);
let formError = $state<string | null>(null);

let preview = $state<number[]>([]);
let previewError = $state<string | null>(null);

let triggering = $state(false);
let confirmingTrigger = $state(false);

const canCreate = $derived(identity.can("create", "Trigger"));
const canTrigger = $derived(identity.can("update", "Trigger"));
const uid = $props.id();

/** What the form describes: a pattern with timezone, or an interval. */
const formSpec = $derived(
  formMode === "cron"
    ? { pattern: formPattern.trim(), tz: formTz.trim() || undefined }
    : { every: joinInterval(formAmount, formUnit) },
);

/** Fills the form from the proposal. */
function resetForm() {
  const data = entry.data;
  formError = null;
  formName = proposalString(data, "name") ?? id;
  formDescription = proposalString(data, "description") ?? "";
  const every = proposalNumber(data, "every");
  const pattern = proposalString(data, "pattern");
  formMode = every !== undefined && pattern === undefined ? "interval" : "cron";
  formPattern = pattern ?? "";
  formTz = proposalString(data, "tz") ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (every !== undefined) ({ amount: formAmount, unit: formUnit } = splitInterval(every));
  formLimit = proposalNumber(data, "limit");
}

let request = 0;
/**
 * Loads the schedule.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const current = id;
  const requestId = ++request;
  if (!silent) loading = true;
  try {
    const res = await authFetch("/ext/scheduler/schedules");
    if (!res.ok) throw new Error(await responseError(res));
    const list = (await res.json()) as ScheduleEntry[];
    if (requestId !== request) return;
    const wasLoaded = loaded;
    schedule = list.find((s) => s.id === current) ?? null;
    loaded = true;
    loadError = null;
    if (!wasLoaded) resetForm();
  } catch (err) {
    if (requestId === request && !silent) loadError = err instanceof Error ? err.message : String(err);
  } finally {
    if (requestId === request) loading = false;
  }
}

$effect(() => {
  void id;
  untrack(() => load());
});

// The schedule list arrives over the WebSocket after every change.
let firstEmission = true;
const unsubSchedules = schedules.subscribe((list) => {
  if (firstEmission) {
    firstEmission = false;
    return;
  }
  if (loaded) schedule = list.find((s) => s.id === id) ?? null;
});
const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  unsubSchedules();
  unsubReconnect();
});

// Preview the next runs while the form is shown, a moment after the last edit.
let previewRequest = 0;
$effect(() => {
  if (!loaded || schedule) return;
  const spec = formSpec;
  const previewId = ++previewRequest;
  const timer = setTimeout(async () => {
    if (!spec.pattern && !spec.every) {
      preview = [];
      previewError = null;
      return;
    }
    try {
      const res = await authFetch(`/ext/scheduler/preview?${previewQuery(spec, PREVIEW_COUNT)}`);
      if (previewId !== previewRequest) return;
      if (!res.ok) {
        preview = [];
        previewError = await responseError(res);
        return;
      }
      preview = ((await res.json()).next ?? []) as number[];
      previewError = null;
    } catch (err) {
      if (previewId === previewRequest) previewError = err instanceof Error ? err.message : String(err);
    }
  }, 300);
  return () => clearTimeout(timer);
});

/** Creates the schedule from the form. */
async function create() {
  formError = null;
  const name = formName.trim();
  if (!name) {
    formError = t("chat.present.schedule.nameRequired");
    return;
  }
  if (!formSpec.pattern && !formSpec.every) {
    formError = t("chat.present.schedule.repeatRequired");
    return;
  }
  if (previewError) {
    formError = previewError;
    return;
  }
  const description = formDescription.trim();
  saving = true;
  try {
    const res = await authFetch("/ext/scheduler/schedules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        name,
        ...(description ? { description } : {}),
        ...formSpec,
        ...(formLimit ? { limit: formLimit } : {}),
      }),
    });
    if (!res.ok) throw new Error(await responseError(res));
    toast.success(t("chat.present.schedule.created", { name }));
    note("create");
    await load(true);
  } catch (err) {
    formError = err instanceof Error ? err.message : String(err);
  } finally {
    saving = false;
  }
}

/** Fires the schedule once now (does not count as a scheduled run). */
async function triggerNow() {
  if (triggering) return;
  triggering = true;
  try {
    const res = await authFetch(`/ext/scheduler/schedules/${encodeURIComponent(id)}/trigger`, { method: "POST" });
    if (!res.ok) throw new Error(await responseError(res));
    toast.success(t("chat.present.schedule.triggered", { name: schedule?.name ?? id }));
    note("trigger");
  } catch (err) {
    toast.error(t("chat.present.schedule.triggerFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    triggering = false;
  }
}
</script>

<PresentCard
  title={id}
  summary={entry.summary}
  icon={ClockIcon}
  href={schedule ? "#/schedules" : undefined}
  loading={loading && !loaded}
>
  {#if loadError && !loaded}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if schedule}
    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-medium">{schedule.name}</span>
        <Badge variant="secondary" class="font-normal {schedule.pattern ? "font-mono" : ""}"
          >{formatRepeat(schedule)}</Badge
        >
        {#if schedule.pattern && schedule.tz}
          <span class="text-xs text-muted-foreground">{schedule.tz}</span>
        {/if}
      </div>
      {#if schedule.description}
        <p class="text-muted-foreground line-clamp-2">{schedule.description}</p>
      {/if}
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span class="flex-1 text-xs text-muted-foreground">
          {t("schedules.next", { time: formatTimestamp(schedule.next, "-") })}
          ·
          {t("chat.present.schedule.runs", {
            runs: schedule.limit != null ? `${schedule.executions}/${schedule.limit}` : String(schedule.executions),
          })}
        </span>
        {#if canTrigger}
          <Button size="sm" variant="outline" disabled={triggering} onclick={() => (confirmingTrigger = true)}>
            <PlayIcon size={14} class="mr-1" aria-hidden="true" />
            {triggering ? t("schedules.triggering") : t("chat.present.schedule.runNow")}
          </Button>
        {/if}
      </div>
    </div>

    <AlertDialog
      open={confirmingTrigger}
      title={t("chat.present.schedule.runNowConfirmTitle", { name: schedule.name })}
      description={t("chat.present.schedule.runNowConfirmMessage")}
      confirmLabel={t("chat.present.schedule.runNow")}
      cancelLabel={t("common.cancel")}
      confirmVariant="default"
      onConfirm={() => {
        confirmingTrigger = false;
        triggerNow();
      }}
      onCancel={() => {
        confirmingTrigger = false;
      }}
    />
  {:else if loaded}
    <div class="space-y-3">
      <p class="text-muted-foreground">{t("chat.present.schedule.proposed")}</p>
      {#if canCreate}
        <div class="space-y-1">
          <label for="{uid}-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
          <Input autocomplete="off" id="{uid}-name" type="text" maxlength={200} bind:value={formName} />
        </div>
        <div class="space-y-1">
          <label for="{uid}-description" class="text-xs font-medium text-muted-foreground">
            {t("globalSecrets.descriptionLabel")}
          </label>
          <Input autocomplete="off" id="{uid}-description" type="text" maxlength={500} bind:value={formDescription} />
        </div>
        <div class="grid grid-cols-[auto_1fr] items-end gap-3">
          <div class="space-y-1">
            <label for="{uid}-mode" class="text-xs font-medium text-muted-foreground">
              {t("chat.present.schedule.repeat")}
            </label>
            <NativeSelect id="{uid}-mode" bind:value={formMode}>
              <option value="cron">{t("chat.present.schedule.modeCron")}</option>
              <option value="interval">{t("chat.present.schedule.modeInterval")}</option>
            </NativeSelect>
          </div>
          {#if formMode === "cron"}
            <Input
              autocomplete="off"
              aria-label={t("chat.present.schedule.pattern")}
              type="text"
              class="font-mono"
              placeholder="0 9 * * 1-5"
              bind:value={formPattern}
            />
          {:else}
            <div class="flex gap-2">
              <Input
                aria-label={t("chat.present.schedule.every")}
                type="number"
                min={1}
                class="w-24"
                bind:value={formAmount}
              />
              <NativeSelect aria-label={t("chat.present.schedule.unit")} bind:value={formUnit}>
                <option value="s">{t("chat.present.schedule.unitSeconds")}</option>
                <option value="min">{t("chat.present.schedule.unitMinutes")}</option>
                <option value="h">{t("chat.present.schedule.unitHours")}</option>
              </NativeSelect>
            </div>
          {/if}
        </div>
        {#if formMode === "cron"}
          <div class="space-y-1">
            <label for="{uid}-tz" class="text-xs font-medium text-muted-foreground">
              {t("chat.present.schedule.timezone")}
            </label>
            <Input autocomplete="off" id="{uid}-tz" type="text" placeholder="Europe/Berlin" bind:value={formTz} />
          </div>
        {/if}
        {#if previewError}
          <p class="text-xs text-destructive">{previewError}</p>
        {:else if preview.length > 0}
          <p class="text-xs text-muted-foreground">
            {t("chat.present.schedule.nextRuns")}
            {preview.map((ts) => formatTimestamp(ts)).join(" · ")}
          </p>
        {/if}
        {#if formLimit}
          <p class="text-xs text-muted-foreground">{t("chat.present.schedule.limit", { count: formLimit })}</p>
        {/if}
        {#if formError}
          <p class="text-sm text-destructive" role="alert">{formError}</p>
        {/if}
        <div class="flex justify-end">
          <Button size="sm" disabled={saving} onclick={create}>
            {saving ? t("common.saving") : t("common.create")}
          </Button>
        </div>
      {:else}
        <p class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</p>
      {/if}
    </div>
  {/if}
</PresentCard>
