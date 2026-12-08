<script lang="ts">
import ArrowCounterClockwiseIcon from "phosphor-svelte/lib/ArrowCounterClockwiseIcon";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";
import { toast } from "$lib/toast.svelte";
import { responseError } from "$lib/utils";

/**
 * "Run again" action for a finished (completed or failed) workflow run: starts
 * a new run with the same trigger payload. The original run stays unchanged;
 * the new run also shows up via the `workflow_started` WebSocket event. A
 * refusal shows the server's reason in an error toast.
 */
interface Props {
  /** ID of the finished run. */
  runId: string;
  /** Button size. */
  size?: "xs" | "sm";
  /** Called with the new run's ID once it started (e.g. to open it). */
  onStarted?: (newRunId: string) => void;
}

let { runId, size = "sm", onStarted }: Props = $props();

let rerunning = $state(false);

async function rerun() {
  if (rerunning) return;
  rerunning = true;
  try {
    const res = await authFetch(`/ext/workflows/runs/${encodeURIComponent(runId)}/rerun`, { method: "POST" });
    if (!res.ok) throw new Error(await responseError(res));
    const data = (await res.json().catch(() => null)) as { workflowRunId?: unknown } | null;
    if (typeof data?.workflowRunId === "string") onStarted?.(data.workflowRunId);
  } catch (err) {
    toast.error(t("runs.rerunFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    rerunning = false;
  }
}
</script>

<Button
  {size}
  variant="outline"
  class="whitespace-nowrap"
  disabled={rerunning}
  title={t("runs.rerunHint")}
  onclick={(e: Event) => {
    e.stopPropagation();
    rerun();
  }}
>
  <ArrowCounterClockwiseIcon size={size === "xs" ? 12 : 14} class="mr-1" aria-hidden="true" />
  {rerunning ? t("runs.rerunning") : t("runs.rerun")}
</Button>
