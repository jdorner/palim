<script lang="ts">
import PlayIcon from "phosphor-svelte/lib/PlayIcon";
import { onDestroy } from "svelte";
import { schedules } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import IconAction from "$lib/components/IconAction.svelte";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { ensureOk } from "$lib/http";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { toast } from "$lib/toast.svelte";
import { formatTimestamp } from "$lib/utils";
import { revealLinked } from "$lib/workflows/graph/revealLinked";
import { formatRepeat } from "$lib/workflows/scheduleRepeat";
import { PERMISSIONS } from "$shared/auth";
import type { ScheduleEntry } from "$shared/schedules";
import DeleteButton from "../common/DeleteButton.svelte";
import PermissionNotice from "../common/PermissionNotice.svelte";

interface Props {
  /** The entry the page was linked to (e.g. from a workflow's trigger), marked and scrolled to. */
  linkedRef?: string | null;
}

let { linkedRef = null }: Props = $props();

let items = $state<ScheduleEntry[]>([]);
let sortedItems = $derived([...items].sort((a, b) => a.id.localeCompare(b.id)));
let loading = $state(true);
let error = $state<string | null>(null);
let errorDetail = $state<string | null>(null);

async function fetchSchedules() {
  loading = true;
  error = null;
  errorDetail = null;
  try {
    const res = await authFetch("/ext/scheduler/schedules");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    items = await res.json();
    schedules.set(items);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    errorDetail = msg || t("common.unknownError");
    if (msg.includes("Failed to fetch") || msg.includes("502") || msg.includes("503") || msg.includes("NetworkError")) {
      error = t("common.serverUnreachable");
    } else {
      error = t("schedules.loadFailed");
    }
  } finally {
    loading = false;
  }
}

/** Keep local state in sync when the global store is updated (e.g. via WebSocket). */
const unsubscribe = schedules.subscribe((value) => {
  if (value.length > 0 || !loading) {
    items = value;
  }
});

onDestroy(() => {
  unsubscribe();
});

/** Drops a deleted schedule from the list (the DELETE itself is sent by DeleteButton). */
function removeSchedule(id: string) {
  items = items.filter((s) => s.id !== id);
  schedules.set(items);
}

/** Whether the user may change triggers: one permission covers creating, changing and deleting them. */
const canWrite = $derived(identity.can("update", "Trigger"));

let triggeringId = $state<string | null>(null);

async function triggerSchedule(id: string) {
  triggeringId = id;
  try {
    await ensureOk(await authFetch(`/ext/scheduler/schedules/${id}/trigger`, { method: "POST" }));
  } catch (err) {
    const error = err instanceof Error ? err.message : t("common.unknownError");
    toast.error(t("chat.present.schedule.triggerFailed", { error }));
  } finally {
    triggeringId = null;
  }
}

$effect(() => {
  fetchSchedules();
});
</script>

<!-- Row actions: Run now, Delete rightmost as a muted trash icon -->
{#snippet actions(schedule: ScheduleEntry)}
  <IconAction
    label={triggeringId === schedule.id ? t("schedules.triggering") : t("schedules.trigger")}
    icon={PlayIcon}
    disabled={triggeringId === schedule.id}
    onclick={() => triggerSchedule(schedule.id)}
  />
  <DeleteButton
    url="/ext/scheduler/schedules/{schedule.id}"
    confirmTitle={t("schedules.deleteTitle")}
    confirmMessage={t("schedules.deleteConfirm", { name: schedule.name })}
    iconOnly
    onDeleted={() => removeSchedule(schedule.id)}
  />
{/snippet}

<div class="space-y-4">
  <PermissionNotice needs={[PERMISSIONS.TRIGGERS_WRITE]} />
  {#if loading}
    <LoadingIndicator />
  {:else if error}
    <div class="error-card">
      <p class="error-card-message">{error}</p>
      {#if errorDetail}
        <p class="error-card-detail">{errorDetail}</p>
      {/if}
    </div>
  {:else if items.length === 0}
    <p class="text-sm text-muted-foreground">{t("schedules.empty")}</p>
  {:else}
    <!-- Mobile & Tablet: Card layout -->
    <div class="responsive-cards">
      {#each sortedItems as schedule (schedule.id)}
        <div class="rounded-md border border-border p-4 space-y-3" {@attach revealLinked(linkedRef === schedule.id)}>
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="font-medium block truncate">{schedule.name}</span>
              {#if schedule.description}
                <p class="text-xs text-muted-foreground mt-0.5 line-clamp-2">{schedule.description}</p>
              {/if}
            </div>
            <Badge variant="secondary" class="shrink-0 font-normal {schedule.pattern ? "font-mono" : ""}"
              >{formatRepeat(schedule)}</Badge
            >
          </div>

          <div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
            <span>{t("schedules.next", { time: formatTimestamp(schedule.next, "-") })}</span>
            <code class="text-xs font-mono">{schedule.id}</code>
          </div>

          {#if canWrite}
            <hr>

            <div class="flex flex-wrap items-center gap-2">
              {@render actions(schedule)}
            </div>
          {/if}
        </div>
      {/each}
    </div>

    <!-- Desktop: Table layout -->
    <div class="responsive-table rounded-md border border-border">
      <Table>
        <TableHeader class="bg-muted/30">
          <TableRow>
            <TableHead>{t("common.name")}</TableHead>
            <TableHead>{t("schedules.colId")}</TableHead>
            <TableHead>{t("schedules.colRepeat")}</TableHead>
            <TableHead>{t("schedules.colRuns")}</TableHead>
            <TableHead>{t("schedules.colNextRun")}</TableHead>
            {#if canWrite}
              <TableHead class="text-center">{t("common.actions")}</TableHead>
            {/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each sortedItems as schedule (schedule.id)}
            <TableRow {@attach revealLinked(linkedRef === schedule.id)}>
              <TableCell>
                <span class="font-medium">{schedule.name}</span>
                {#if schedule.description}
                  <p class="text-xs text-muted-foreground mt-0.5">{schedule.description}</p>
                {/if}
              </TableCell>
              <TableCell class="wrap-break-word">
                <code class="text-xs text-muted-foreground">{schedule.id}</code>
              </TableCell>
              <TableCell class="whitespace-nowrap">
                <Badge variant="secondary" class="font-normal {schedule.pattern ? "font-mono" : ""}"
                  >{formatRepeat(schedule)}</Badge
                >
              </TableCell>
              <TableCell class="text-sm text-muted-foreground whitespace-nowrap">
                {schedule.limit != null ? `${schedule.executions}/${schedule.limit}` : `${schedule.executions}/\u221E`}
              </TableCell>
              <TableCell class="text-sm text-muted-foreground">
                {formatTimestamp(schedule.next, "-")}
              </TableCell>
              {#if canWrite}
                <TableCell class="text-right w-1">
                  <div class="inline-flex items-center justify-end gap-1 flex-nowrap">
                    {@render actions(schedule)}
                  </div>
                </TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</div>
