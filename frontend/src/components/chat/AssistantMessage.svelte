<!--
@component
One assistant (or system) message: its segments in order and the action row.
Renders a response both while it streams and once it is finished, so the end of
a stream changes the message in place instead of rebuilding it.
-->
<script lang="ts">
import ArrowCounterClockwiseIcon from "phosphor-svelte/lib/ArrowCounterClockwiseIcon";
import BookOpenIcon from "phosphor-svelte/lib/BookOpenIcon";
import BrainIcon from "phosphor-svelte/lib/BrainIcon";
import CaretDownIcon from "phosphor-svelte/lib/CaretDownIcon";
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import CheckIcon from "phosphor-svelte/lib/CheckIcon";
import CopyIcon from "phosphor-svelte/lib/CopyIcon";
import SpinnerGapIcon from "phosphor-svelte/lib/SpinnerGapIcon";
import TerminalIcon from "phosphor-svelte/lib/TerminalIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import WrenchIcon from "phosphor-svelte/lib/WrenchIcon";
import type { Message, MessageSegment } from "$lib/chat/chatStore";
import type { StreamSegment } from "$lib/chat/chatStreamStore.svelte";
import { t } from "$lib/i18n.svelte";
import { settings } from "$lib/settingsStore.svelte";
import ChatMarkdown from "../markdown/ChatMarkdown.svelte";
import PresentSegment from "../present/PresentSegment.svelte";
import ContextGauge from "./ContextGauge.svelte";

interface Props {
  msg: Message;
  /** Whether the response is still streaming in. */
  streaming?: boolean;
  /** Whether actions that change the conversation are unavailable. */
  locked?: boolean;
  /** Whether an action button of this message has been used. */
  actionsDone?: boolean;
  /** Context window size of the selected model (in tokens), for percentage display. */
  contextWindow?: number | null;
  /** Called when an action button of the segment at `segIndex` is clicked. */
  onAction?: (endpoint: string, method: string, segIndex: number) => void;
  onRegenerate?: (msg: Message) => void;
  onDelete?: (msg: Message) => void;
}

let {
  msg,
  streaming = false,
  locked = false,
  actionsDone = false,
  contextWindow = null,
  onAction,
  onRegenerate,
  onDelete,
}: Props = $props();

let segments = $derived<(MessageSegment | StreamSegment)[]>(msg.segments ?? []);

/** Whether the agent is at work without producing text or thinking (nothing yet, or after a tool or card). */
let waiting = $derived(streaming && ["tools", "present", undefined].includes(segments.at(-1)?.type));

/** Indexes of the thinking blocks toggled from their default state. */
let toggledThinking = $state<number[]>([]);

/** Returns whether a thinking block should be shown expanded. */
function isThinkingExpanded(index: number): boolean {
  return settings.thinkingExpanded !== toggledThinking.includes(index);
}

function toggleThinking(index: number) {
  toggledThinking = toggledThinking.includes(index)
    ? toggledThinking.filter((i) => i !== index)
    : [...toggledThinking, index];
}

/** Whether the response was just copied (drives the "Copied" feedback). */
let copied = $state(false);
let copiedTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Returns the markdown source of the response: its text segments joined by
 * blank lines (thinking, tools, and cards are excluded).
 */
function responseMarkdown(): string {
  const text = segments
    .flatMap((s) => (s.type === "text" ? [s.content.trim()] : []))
    .filter(Boolean)
    .join("\n\n");
  return text || msg.content;
}

/** Copies the response to the clipboard as markdown. */
async function copyResponse() {
  try {
    await navigator.clipboard.writeText(responseMarkdown());
    copied = true;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      copied = false;
    }, 1500);
  } catch (err) {
    console.error("Copy failed:", err);
  }
}
</script>

<div class="space-y-4">
  {#each segments as seg, si (si)}
    {const active = $derived(streaming && si === segments.length - 1)}
    {#if seg.type === "text"}
      <div class="flex justify-start">
        <div class="min-w-0 max-w-full overflow-x-auto rounded-lg px-4 py-2 text-sm bg-muted text-foreground">
          <ChatMarkdown content={seg.content} streaming={active} />
        </div>
      </div>
    {:else if seg.type === "thinking"}
      {const expanded = $derived(isThinkingExpanded(si))}
      <div class="flex justify-start">
        <div class="min-w-0 max-w-[80%]">
          <button
            type="button"
            class="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted/80 transition-colors"
            onclick={() => toggleThinking(si)}
            aria-expanded={expanded}
            aria-label={t("chat.toggleThinking")}
          >
            {#if expanded}
              <CaretDownIcon class="w-3 h-3 shrink-0" aria-hidden="true" />
            {:else}
              <CaretRightIcon class="w-3 h-3 shrink-0" aria-hidden="true" />
            {/if}
            <BrainIcon class="w-3 h-3 shrink-0 {active ? "animate-pulse" : ""}" aria-hidden="true" />
            <span>{active ? t("chat.thinkingActive") : t("chat.thinking")}</span>
          </button>
          {#if expanded}
            <div
              class="mt-1 overflow-x-auto rounded-lg px-4 py-2 text-sm border border-border/50 bg-muted/30 text-muted-foreground italic"
            >
              <ChatMarkdown content={seg.content} streaming={active} />
            </div>
          {/if}
        </div>
      </div>
    {:else if seg.type === "tools"}
      <div class="flex justify-start">
        <div class="min-w-0 max-w-[80%] bg-none">
          <div class="flex flex-row flex-wrap items-start gap-1">
            {#each seg.tools as tc, j (j)}
              {const running = $derived("running" in tc && tc.running)}
              <span
                title={tc.summary}
                class="inline-flex items-center gap-1.5 rounded px-2 py-1 text-xs font-mono border-muted border cursor-default
                  {running ? "text-primary" : "text-muted-foreground"}"
              >
                {#if running}
                  <SpinnerGapIcon class="w-3 h-3 shrink-0 animate-spin" aria-hidden="true" />
                  <span class="truncate">{tc.summary}</span>
                {:else if tc.summary.startsWith("skill read")}
                  <BookOpenIcon class="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span class="truncate">{tc.summary.replace("skill read", "")}</span>
                {:else if tc.name === "exec"}
                  <TerminalIcon class="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span class="truncate">{tc.summary}</span>
                {:else}
                  <WrenchIcon class="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span class="truncate">{tc.name}</span>
                {/if}
              </span>
            {/each}
          </div>
        </div>
      </div>
    {:else if seg.type === "actions"}
      <div class="flex justify-start">
        <div class="flex gap-2 mt-2">
          {#each seg.actions as action, j (j)}
            <button
              type="button"
              class="inline-flex items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors
                {action.variant === "destructive"
                ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                : "bg-primary text-primary-foreground hover:bg-primary/90"}"
              onclick={() => onAction?.(action.endpoint, action.method, si)}
            >
              {action.label}
            </button>
          {/each}
        </div>
      </div>
    {:else if seg.type === "present"}
      <PresentSegment entry={seg.entry} />
    {/if}
  {/each}

  {#if waiting}
    <div class="flex justify-start">
      <div class="max-w-[80%] rounded-lg px-4 py-2 text-sm bg-muted text-foreground">
        <div class="flex items-center gap-2 text-xs text-muted-foreground">
          <span class="inline-flex gap-1">
            {#each [0, 150, 300] as delay (delay)}
              <span
                class="w-1.5 h-1.5 rounded-full bg-muted-foreground animate-bounce"
                style="animation-delay: {delay}ms;"
              ></span>
            {/each}
          </span>
        </div>
      </div>
    </div>
  {/if}

  <!-- Action row (not for system messages and messages with action buttons).
       Invisible while streaming, so its space is already taken when the response ends. -->
  {#if msg.role === "assistant" && !actionsDone && !segments.some((s) => s.type === "actions")}
    <div class="flex justify-start pl-1 gap-0.5 {streaming ? "invisible" : ""}">
      {#if onRegenerate}
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors disabled:opacity-50 disabled:pointer-events-none"
          onclick={() => onRegenerate?.(msg)}
          disabled={locked}
          aria-label={t("chat.regenerateResponse")}
        >
          <ArrowCounterClockwiseIcon class="w-3 h-3" aria-hidden="true" />
          {t("chat.regenerate")}
        </button>
      {/if}
      <button
        type="button"
        class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        onclick={copyResponse}
        aria-label={copied ? t("common.copied") : t("chat.copyResponse")}
        title={t("chat.copyAsMarkdown")}
      >
        {#if copied}
          <CheckIcon class="w-3 h-3" aria-hidden="true" />
          {t("common.copied")}
        {:else}
          <CopyIcon class="w-3 h-3" aria-hidden="true" />
          {t("common.copy")}
        {/if}
      </button>
      {#if onDelete}
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-50 disabled:pointer-events-none"
          onclick={() => onDelete?.(msg)}
          disabled={locked}
          aria-label={t("chat.deleteResponse")}
        >
          <TrashIcon class="w-3 h-3" aria-hidden="true" />
          {t("common.delete")}
        </button>
      {/if}
      {#if msg.usage && contextWindow && contextWindow > 0}
        <ContextGauge usedTokens={msg.usage.totalTokens} maxTokens={contextWindow} />
      {/if}
    </div>
  {/if}
</div>
