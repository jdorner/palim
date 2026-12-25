<script lang="ts">
import ArrowCounterClockwiseIcon from "phosphor-svelte/lib/ArrowCounterClockwiseIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { onMount, tick } from "svelte";
import { authFetch } from "$lib/auth";
import { withReply } from "$lib/chat/chatSessionSync";
import type { Message } from "$lib/chat/chatStore";
import { updateMessageContent } from "$lib/chat/chatStore";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";
import AssistantMessage from "./AssistantMessage.svelte";

interface Props {
  messages?: Message[];
  /** The response being streamed, shown as the last message. */
  streamingMessage?: Message | null;
  error?: string | null;
  /** Context window size of the selected model (in tokens), for percentage display. */
  contextWindow?: number | null;
  /** Whether server-bound actions should be disabled (e.g. no connection). */
  disabled?: boolean;
  /** Whether the server connection is lost (shows overlay). */
  disconnected?: boolean;
  onRetry?: () => void;
  onRegenerate?: (msg: Message) => void;
  onDeleteMessage?: (msg: Message) => void;
  onEditMessage?: (msg: Message, newContent: string) => void;
}

let {
  messages = [],
  streamingMessage = null,
  error = null,
  contextWindow = null,
  disabled = false,
  disconnected = false,
  onRetry,
  onRegenerate,
  onDeleteMessage,
  onEditMessage,
}: Props = $props();

let streaming = $derived(streamingMessage !== null);

/**
 * The messages to render. The streamed response is an ordinary entry that
 * keeps its ID when it finishes, so its DOM stays in place.
 */
let entries = $derived(streamingMessage ? withReply(messages, streamingMessage) : messages);

/** Whether actions that change the conversation are unavailable. */
let locked = $derived(disabled || streaming);

let container = $state<HTMLDivElement | undefined>(undefined);
let editingId = $state<string | null>(null);
let editValue = $state("");
let editTextareaEl = $state<HTMLTextAreaElement | undefined>(undefined);

/**
 * Whether auto-scroll is active. Starts true, becomes false when the user
 * scrolls away from the bottom, and re-engages when they scroll back down.
 */
let userAtBottom = $state(true);

/** Returns true if the user is near the bottom of the container. */
function isNearBottom(): boolean {
  if (!container) return true;
  return container.scrollTop + container.clientHeight >= container.scrollHeight - 40;
}

// Auto-scroll is toggled by scroll DIRECTION, not a time window: pins/content
// growth only move scrollTop down, so an upward delta means the user scrolled
// up. This works during rapid streaming, where a suppression window would never
// close and would trap the user at the bottom.
let lastScrollTop = 0;

function pinToBottom() {
  if (!container) return;
  container.scrollTop = container.scrollHeight;
  lastScrollTop = container.scrollTop;
}

function handleScroll() {
  if (!container) return;
  const current = container.scrollTop;
  if (current < lastScrollTop - 1) {
    userAtBottom = false;
  } else if (isNearBottom()) {
    userAtBottom = true;
  }
  lastScrollTop = current;
}

function scrollToBottom() {
  if (container && userAtBottom) {
    pinToBottom();
    // Markdown (comark + rangi) renders asynchronously, so a single sync scroll
    // lands short. Re-pin over the next frames once that layout flushes; the
    // ResizeObserver below covers slower growth (e.g. lazy Mermaid).
    requestAnimationFrame(() => {
      if (container && userAtBottom) {
        pinToBottom();
        requestAnimationFrame(() => {
          if (container && userAtBottom) pinToBottom();
        });
      }
    });
  }
}

// Re-pin when content grows after the reactive tick (async markdown, lazy
// Mermaid, images). The observer is re-subscribed to the current children below
// since `{#each}` adds/removes elements.
let contentObserver: ResizeObserver | undefined;

onMount(() => {
  contentObserver = new ResizeObserver(() => {
    if (container && userAtBottom) {
      pinToBottom();
    }
  });
  return () => contentObserver?.disconnect();
});

$effect(() => {
  entries;
  if (!container || !contentObserver) return;
  contentObserver.disconnect();
  for (const child of Array.from(container.children)) {
    contentObserver.observe(child);
  }
});

/** Re-engage auto-scroll when a new streaming response starts. */
$effect(() => {
  if (streaming) {
    userAtBottom = true;
  }
});

$effect(() => {
  entries;
  error;
  scrollToBottom();
});

function startEdit(msg: Message) {
  editingId = msg.id;
  editValue = msg.content;
  tick().then(() => {
    if (editTextareaEl) {
      editTextareaEl.focus();
      autoResizeTextarea(editTextareaEl);
    }
  });
}

function autoResizeTextarea(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

function cancelEdit() {
  editingId = null;
  editValue = "";
}

function commitEdit(msg: Message) {
  const trimmed = editValue.trim();
  if (!trimmed) {
    cancelEdit();
    return;
  }
  onEditMessage?.(msg, trimmed);
  editingId = null;
  editValue = "";
}

function handleEditKeydown(e: KeyboardEvent, msg: Message) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    if (!locked) commitEdit(msg);
  } else if (e.key === "Escape") {
    cancelEdit();
  }
}

/** Tracks which action segments have been executed (by message ID + segment index). */
let executedActions = $state<Set<string>>(new Set());

/**
 * Handles clicking an action button in a message segment.
 * Calls the endpoint, then replaces the actions segment with a result text.
 */
async function handleActionClick(endpoint: string, method: string, msgId: string, segIndex: number) {
  const key = `${msgId}-${segIndex}`;
  if (executedActions.has(key)) return;

  try {
    // Find the action to check if it has a body payload
    const msg = messages.find((m) => m.id === msgId);
    const seg = msg?.segments?.[segIndex];
    const action = seg?.type === "actions" ? seg.actions.find((a) => a.endpoint === endpoint) : undefined;

    const fetchInit: RequestInit = { method };
    if (action?.body) {
      fetchInit.headers = { "Content-Type": "application/json" };
      fetchInit.body = JSON.stringify(action.body);
    }

    const res = await authFetch(endpoint, fetchInit);
    const body = await res.json();
    const resultText = res.ok
      ? t("chat.actionDone", { message: body.message || t("chat.done") })
      : t("chat.actionFailed", { error: body.error || t("chat.failedStatus", { status: res.status }) });

    executedActions = new Set([...executedActions, key]);

    // Update the message content to reflect the action result
    if (msg?.segments) {
      const updatedSegments = msg.segments.map((seg, i) =>
        i === segIndex ? { type: "text" as const, content: resultText } : seg,
      );
      // Mutate in place so Svelte 5 reactivity picks up the change immediately
      msg.segments = updatedSegments;
      await updateMessageContent(msgId, `${msg.content}\n\n${resultText}`, updatedSegments);
    }
  } catch (err) {
    console.error("Action failed:", err);
  }
}
</script>

<div
  bind:this={container}
  onscroll={handleScroll}
  class="flex-1 overflow-y-auto p-4 space-y-4 relative"
  role="log"
  aria-live="polite"
  aria-label={t("chat.messagesLabel")}
>
  {#if disconnected}
    <div class="sticky top-0 z-10 flex justify-center pointer-events-none">
      <div
        class="inline-flex items-center gap-2 rounded-lg border border-border bg-background px-4 py-2 text-sm text-foreground shadow-md pointer-events-auto"
      >
        <span class="w-2 h-2 rounded-full bg-destructive animate-pulse"></span>
        {t("chat.connectionLost")}
      </div>
    </div>
  {/if}
  {#if messages.length === 0 && !streaming}
    <div class="flex items-center justify-center h-full text-muted-foreground text-sm">
      <p>{t("chat.noMessages")}</p>
    </div>
  {/if}

  {#each entries as msg, msgIndex (msg.id)}
    {#if msg.role === "user"}
      <!-- User message -->
      <div class="flex justify-end">
        <div
          class="rounded-lg px-4 py-2 text-sm bg-primary text-primary-foreground {editingId === msg.id
            ? "max-w-full w-full"
            : "max-w-[80%]"}"
        >
          {#if editingId === msg.id}
            <textarea
              bind:this={editTextareaEl}
              bind:value={editValue}
              onkeydown={(e) => handleEditKeydown(e, msg)}
              oninput={(e) => autoResizeTextarea(e.currentTarget)}
              class="w-full resize-none rounded border-0 border-primary-foreground/30 bg-primary/80 text-primary-foreground px-2 py-1 text-sm focus:outline-none focus:ring-1 focus:ring-primary-foreground/50 overflow-hidden"
              aria-label={t("chat.editMessage")}
            ></textarea>
            <div class="flex justify-end gap-1 mt-1">
              <button
                type="button"
                class="px-2 py-0.5 text-xs rounded bg-primary-foreground/20 text-primary-foreground hover:bg-primary-foreground/30 transition-colors"
                onclick={() => cancelEdit()}
              >
                {t("common.cancel")}
              </button>
              <button
                type="button"
                class="px-2 py-0.5 text-xs rounded bg-primary-foreground/20 text-primary-foreground hover:bg-primary-foreground/30 transition-colors disabled:opacity-50 disabled:pointer-events-none"
                onclick={() => commitEdit(msg)}
                disabled={locked}
              >
                {t("chat.sendShort")}
              </button>
            </div>
          {:else}
            <p class="whitespace-pre-wrap">{msg.content}</p>
          {/if}
        </div>
      </div>
      {#if editingId !== msg.id && onEditMessage}
        <div class="flex justify-end pr-1">
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50 disabled:pointer-events-none"
            onclick={() => startEdit(msg)}
            disabled={locked}
            aria-label={t("chat.editMessage")}
          >
            <PencilSimpleIcon class="w-3 h-3" aria-hidden="true" />
            {t("common.edit")}
          </button>
          {#if onDeleteMessage}
            <button
              type="button"
              class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50 disabled:pointer-events-none"
              onclick={() => onDeleteMessage?.(msg)}
              disabled={locked}
              aria-label={t("chat.deleteMessage")}
            >
              <TrashIcon class="w-3 h-3" aria-hidden="true" />
              {t("common.delete")}
            </button>
          {/if}
        </div>
      {/if}
    {:else}
      <AssistantMessage
        {msg}
        streaming={msg === streamingMessage}
        {locked}
        actionsDone={msg.segments?.some((_, i) => executedActions.has(`${msg.id}-${i}`)) ?? false}
        {contextWindow}
        onAction={(endpoint, method, segIndex) => handleActionClick(endpoint, method, msg.id, segIndex)}
        {onRegenerate}
        onDelete={msgIndex < entries.length - 1 ? onDeleteMessage : undefined}
      />
    {/if}
  {/each}

  {#if error}
    <div class="flex justify-start">
      <div class="error-card max-w-[80%] px-3 py-2" role="alert">
        <p class="error-card-message">{error}</p>
        {#if onRetry}
          <Button size="xs" variant="outline" class="mt-2" onclick={onRetry} {disabled}>
            <ArrowCounterClockwiseIcon size={14} class="mr-1.5" aria-hidden="true" />
            {t("common.retry")}
          </Button>
        {/if}
      </div>
    </div>
  {/if}
</div>

<style>
:global {
  .markdown h1 {
    margin-top: 1rem;
    margin-bottom: 0.5rem;
    font-size: x-large;
    font-weight: bold;
  }

  .markdown h2 {
    margin-top: 1rem;
    margin-bottom: 0.5rem;
    font-size: large;
    font-weight: bold;
  }

  .markdown h3 {
    margin-top: 1rem;
    margin-bottom: 0.5rem;
    font-size: medium;
    font-weight: bold;
  }

  .markdown p {
    padding-top: 0.5rem;
    padding-bottom: 0.5rem;
  }

  .markdown ol {
    padding-left: 2rem;
    list-style-type: decimal;
  }
  .markdown ul {
    padding-left: 2rem;
    list-style-type: none;
  }
  .markdown ul > li:before {
    content: "–";
    text-indent: -1em;
    display: inline-block;
  }
  .markdown li {
    padding-top: 0.25rem;
  }
  .markdown table {
    border-collapse: separate;
    border-spacing: 0;
    border: 1px solid hsl(var(--muted-foreground) / 0.3);
    border-radius: 0.375rem;
    overflow: hidden;
    margin: 0.5rem 0;
  }
  .markdown table thead th,
  .markdown table tfoot th {
    color: hsl(var(--muted-foreground));
    background: hsl(var(--muted-foreground) / 0.15);
  }
  .markdown table thead th,
  .markdown table td {
    padding: 0.4em;
    border-bottom: 1px solid hsl(var(--muted-foreground) / 0.3);
    border-right: 1px solid hsl(var(--muted-foreground) / 0.3);
  }
  .markdown table thead th:last-child,
  .markdown table td:last-child {
    border-right: 0;
  }
  .markdown table tbody tr:last-child td {
    border-bottom: 0;
  }
  .markdown hr {
    border-color: hsl(var(--muted-foreground));
    margin-top: 1.5rem;
    margin-bottom: 1.5rem;
  }

  .markdown pre {
    border: 1px solid hsl(var(--muted-foreground));
    padding: 0.5rem;
    margin: 0.5rem;
    border-radius: 0.25rem;
    background: hsl(var(--muted-foreground) / 0.15);
  }

  .markdown code:not(pre code) {
    border-radius: 0.25rem;
    background-color: var(--color-background);
    padding: 0.1rem 0.2rem 0.1rem 0.2rem;
    text-wrap-mode: nowrap;
    font-size: 0.8rem;
  }
}
</style>
