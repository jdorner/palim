<!--
  The human task of a `humanTask` step on the run page: title, assignees, due
  date, history, a link to the portal, and (while open, with hitl:manage)
  cancel. Loads the task from the run detail, so it also works when the step
  started waiting through a live update; remount it when the step's status
  changes.
-->
<script lang="ts">
import ArrowSquareOutIcon from "phosphor-svelte/lib/ArrowSquareOutIcon";
import UserCheckIcon from "phosphor-svelte/lib/UserCheckIcon";
import { onMount } from "svelte";
import { authFetch } from "$lib/auth";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { buttonVariants } from "$lib/components/ui/button/button.svelte";
import { i18n, t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { type HumanTaskEventKind, isNotificationEvent, portalTaskUrl } from "$shared/portal";

interface Props {
  /** The workflow run ID. */
  runId: string;
  /** Slug of the humanTask step. */
  stepSlug: string;
  /** Called once the task was cancelled. */
  onCancelled?: () => void;
}

/** The task as returned in the run detail. */
interface RunTask {
  id: string;
  title: string;
  status: "open" | "completed" | "expired" | "cancelled";
  priority: string;
  dueAt: number | null;
  createdAt: number;
  assignees: { users: string[]; roles: string[] };
  /** Whether any assignee can answer right now. */
  answerable: boolean;
  /** What happened to the task, oldest first. */
  history: {
    at: number;
    kind: HumanTaskEventKind;
    actor: string | null;
    outcome?: string;
    reason?: string;
    /** Who the entry is about (notification entries). */
    users?: string[];
    /** Why notifying them failed. */
    error?: string;
  }[];
}

let { runId, stepSlug, onCancelled }: Props = $props();

let task = $state<RunTask | null>(null);
let loaded = $state(false);
let confirmingCancel = $state(false);
let busy = $state(false);
let error = $state<string | null>(null);
let cancelled = $state(false);

const canManage = $derived(identity.can("manage", "HumanTask"));
const portalLink = $derived(task && identity.portalUrl ? portalTaskUrl(identity.portalUrl, task.id) : null);

onMount(async () => {
  try {
    const res = await authFetch(`/ext/workflows/runs/${encodeURIComponent(runId)}`);
    if (res.ok) {
      const data = (await res.json()) as { steps: { slug: string; humanTask?: RunTask }[] };
      task = data.steps.find((s) => s.slug === stepSlug)?.humanTask ?? null;
    }
  } finally {
    loaded = true;
  }
});

/** One history entry as text, e.g. "Answered by Alice: Approve". */
function eventText(entry: RunTask["history"][number]): string {
  if (isNotificationEvent(entry.kind)) {
    const text = t(`humanTask.event.${entry.kind}`, { users: entry.users?.join(", ") ?? "" });
    return entry.error ? `${text} (${entry.error})` : text;
  }
  const text = entry.actor
    ? t(`humanTask.eventBy.${entry.kind}`, { user: entry.actor })
    : t(`humanTask.event.${entry.kind}`);
  const detail = entry.outcome ?? entry.reason;
  return detail ? `${text}: ${detail}` : text;
}

async function cancelTask() {
  if (!task) return;
  busy = true;
  error = null;
  try {
    const res = await authFetch(`/api/portal/tasks/${encodeURIComponent(task.id)}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    if (res.ok) {
      cancelled = true;
      onCancelled?.();
    } else {
      const data = await res.json().catch(() => null);
      error = data?.error ?? t("humanTask.cancelFailed");
    }
  } catch (err) {
    error = err instanceof Error ? err.message : t("humanTask.cancelFailed");
  } finally {
    busy = false;
    confirmingCancel = false;
  }
}
</script>

<div class="border-t border-border pt-3 mt-3 space-y-3">
  <h4 class="text-xs font-medium text-muted-foreground uppercase tracking-wide flex items-center gap-1.5">
    <UserCheckIcon size={14} aria-hidden="true" />
    {t(loaded && task?.status !== "open" ? "humanTask.headingEnded" : "humanTask.heading")}
  </h4>

  {#if !loaded}
    <p class="text-xs text-muted-foreground">{t("common.loading")}</p>
  {:else if !task}
    <p class="text-xs text-muted-foreground">{t("humanTask.notFound")}</p>
  {:else}
    <div class="space-y-2">
      <p class="text-sm font-medium">{task.title}</p>
      <div class="flex flex-wrap items-center gap-1.5">
        {#if task.priority !== "normal"}
          <Badge variant={task.priority === "high" ? "warning-outline" : "outline"} class="px-1.5 py-0">
            {t(task.priority === "high" ? "humanTask.priorityHigh" : "humanTask.priorityLow")}
          </Badge>
        {/if}
        {#each task.assignees.users as user (user)}
          <Badge variant="secondary" class="font-mono font-normal">{user}</Badge>
        {/each}
        {#each task.assignees.roles as role (role)}
          <Badge variant="secondary" class="font-mono font-normal">{t("humanTask.role", { role })}</Badge>
        {/each}
      </div>
      <p class="text-xs text-muted-foreground">
        {t("humanTask.created", { time: i18n.format.relative(task.createdAt) })}
        {#if task.dueAt && task.status === "open"}
          · {t("humanTask.due", { time: i18n.format.date(task.dueAt) })}
        {/if}
      </p>
    </div>

    {#if task.status === "open" && !task.answerable && !cancelled}
      <p class="warning-box px-3 py-2 text-sm">{t("humanTask.unanswerable")}</p>
    {/if}

    {#if cancelled}
      <p class="text-xs text-muted-foreground">{t("humanTask.cancelled")}</p>
    {:else}
      <div class="flex flex-wrap items-center gap-2">
        {#if portalLink}
          <a
            href={portalLink}
            target="_blank"
            rel="noopener"
            class={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <ArrowSquareOutIcon size={14} class="mr-1.5" aria-hidden="true" />
            {t("humanTask.openInPortal")}
          </a>
        {/if}
        {#if canManage && task.status === "open"}
          {#if confirmingCancel}
            <span class="text-xs text-muted-foreground">{t("humanTask.confirmCancel")}</span>
            <Button size="sm" variant="destructive" disabled={busy} onclick={cancelTask}
              >{t("humanTask.cancel")}</Button
            >
            <Button size="sm" variant="outline" onclick={() => (confirmingCancel = false)}>{t("common.keep")}</Button>
          {:else}
            <Button size="sm" variant="destructive-outline" onclick={() => (confirmingCancel = true)}>
              {t("humanTask.cancel")}
            </Button>
          {/if}
        {/if}
      </div>
    {/if}
    {#if error}
      <p class="text-xs text-destructive" role="alert">{error}</p>
    {/if}

    <div>
      <p class="text-xs font-medium text-muted-foreground mb-1">{t("humanTask.history")}</p>
      <ol class="space-y-1.5">
        {#each task.history as entry, i (i)}
          <li class="text-xs">
            <span class="text-muted-foreground">{i18n.format.date(entry.at)}</span>
            <p class="wrap-break-word">{eventText(entry)}</p>
          </li>
        {/each}
      </ol>
    </div>
  {/if}
</div>
