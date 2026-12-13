<script lang="ts">
import { onMount } from "svelte";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { Dialog } from "$lib/components/ui/dialog";
import { t } from "$lib/i18n.svelte";
import { automationStyle, formatTimestamp } from "$lib/utils";
import type { JobEntry, LogEntry } from "$shared/jobs";
import ChatMarkdown from "../markdown/ChatMarkdown.svelte";

let { job, onClose }: { job?: JobEntry; onClose: () => void } = $props();

/** Header color: the workflow color for workflow steps, else the color of the job's queue type. */
let tone = $derived(
  job ? automationStyle(job.workflowRunId ? "workflow" : (job.queue.split(":")[0] ?? job.queue)).color : undefined,
);

let mergedLogs = $state<LogEntry[]>([]);
let loading = $state(false);

/**
 * Merge cached real-time logs with persisted logs from the API.
 * Persisted logs have accurate timestamps; cached logs fill gaps for in-flight jobs.
 */
async function loadLogs() {
  if (!job) return;

  loading = true;
  try {
    const res = await authFetch(`/api/jobs/${job.id}/logs`);
    if (res.ok) {
      const data = await res.json();
      const persisted: LogEntry[] = (data.logs ?? []).map((l: { message: string; timestamp: number }) => ({
        message: l.message,
        timestamp: l.timestamp,
      }));
      if (persisted.length > 0) {
        mergedLogs = persisted;
        return;
      }
    }
  } catch {
    /* fall through to cached logs */
  } finally {
    loading = false;
  }

  // Fallback to in-memory cached logs from WebSocket
  mergedLogs = job.logs ?? [];
}

onMount(() => {
  loadLogs();
});
</script>

<Dialog open={!!job} title={job ? t("jobs.logsFor", { id: job.id }) : ""} class="max-w-3xl" {tone} {onClose}>
  <div class="max-h-[60vh] overflow-y-auto text-sm">
    {#if loading}
      <div class="flex justify-center py-8"><LoadingIndicator message={t("jobs.loadingLogs")} /></div>
    {:else if mergedLogs.length > 0}
      {#each mergedLogs as log}
        <div class="flex gap-4 py-1 border-b last:border-b-0">
          {#if log.timestamp}
            <span class="text-muted-foreground whitespace-nowrap shrink-0">
              {formatTimestamp(log.timestamp)}
            </span>
          {/if}
          {#if log.message.startsWith("***Thinking:***")}
            <span
              class="thinking-log flex-1 min-w-0 pt-0.5 pr-4 wrap-break-words text-xs font-sans whitespace-pre-line text-muted-foreground"
            >
              <ChatMarkdown content={log.message} />
            </span>
          {:else}
            <span class="flex-1 min-w-0 pt-0.5 pr-4 wrap-break-words text-xs font-sans whitespace-pre-line">
              <ChatMarkdown content={log.message} />
            </span>
          {/if}
        </div>
      {/each}
    {:else}
      <p class="text-center text-muted-foreground py-8">{t("jobs.noLogs")}</p>
    {/if}
  </div>
</Dialog>

<style>
:global(.thinking-log),
:global(.thinking-log *) {
  font-style: italic;
}
</style>
