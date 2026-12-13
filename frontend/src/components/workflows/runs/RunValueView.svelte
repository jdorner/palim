<!--
  Shows one value of a workflow run (a step result or the trigger payload):
  a meta line (kind, count, size, copy action) above the value. Text renders
  as Markdown with a raw toggle, objects and arrays as a highlighted JSON
  block, other values in monospace. Long values are cut off with "Show all";
  copying always takes the full value. Stateless apart from its toggles, so
  other views (e.g. a chat card for a run) can reuse it.
-->
<script lang="ts">
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import LockSimpleIcon from "phosphor-svelte/lib/LockSimpleIcon";
import { Button } from "$lib/components/ui/button";
import { i18n, t } from "$lib/i18n.svelte";
import { describeRunValue, fencedCode, truncateText } from "$lib/workflows/runs/runValue";
import CopyAction from "../../common/CopyAction.svelte";
import ChatMarkdown from "../../markdown/ChatMarkdown.svelte";

interface Props {
  /** The value to show. */
  value: unknown;
  /** The viewer may not see the value: shows the access hint instead. */
  hidden?: boolean;
  /** Text shown when the value is null or undefined. */
  emptyLabel: string;
}

let { value, hidden = false, emptyLabel }: Props = $props();

const info = $derived(describeRunValue(value));
let showAll = $state(false);
let raw = $state(false);
const shown = $derived(showAll ? { text: info.text, truncated: false } : truncateText(info.text));

// A new value (another step) starts collapsed and formatted again.
$effect(() => {
  void value;
  showAll = false;
  raw = false;
});

/** Formats a byte count with the active locale (B, kB, MB). */
function formatSize(bytes: number): string {
  const [amount, unit] =
    bytes < 1024
      ? [bytes, "byte"]
      : bytes < 1024 * 1024
        ? [bytes / 1024, "kilobyte"]
        : [bytes / 1024 / 1024, "megabyte"];
  return i18n.format.number(amount, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 1 });
}

const kindLabel = $derived(
  info.kind === "text"
    ? t("runs.value.text")
    : info.items !== undefined
      ? `${t("runs.value.array")} · ${t("runs.value.items", { count: info.items })}`
      : info.fields !== undefined
        ? `${t("runs.value.object")} · ${t("runs.value.fields", { count: info.fields })}`
        : t("runs.value.scalar"),
);
</script>

{#if hidden}
  {@render emptyState(LockSimpleIcon, t("runs.value.hidden"))}
{:else if info.kind === "empty"}
  {@render emptyState(InfoIcon, emptyLabel)}
{:else}
  <div class="flex flex-col gap-2">
    <div class="flex items-center gap-2 text-xs text-muted-foreground">
      <span class="min-w-0 flex-1 truncate">{kindLabel} · {formatSize(info.bytes)}</span>
      {#if info.kind === "text"}
        <Button size="xs" variant="ghost" onclick={() => (raw = !raw)}>
          {raw ? t("runs.value.formatted") : t("runs.value.raw")}
        </Button>
      {/if}
      <CopyAction value={info.text} label={t("runs.value.copy")} />
    </div>

    {#if info.kind === "json"}
      <!-- text-sm like the chat bubbles, which the code block's em sizes follow -->
      <div class="text-sm"><ChatMarkdown content={fencedCode(shown.text, "json")} /></div>
    {:else if info.kind === "text" && !raw}
      <div class="text-sm"><ChatMarkdown content={shown.text} /></div>
    {:else}
      <pre class="text-xs font-mono whitespace-pre-wrap wrap-break-word rounded bg-muted p-2">{shown.text}</pre>
    {/if}

    {#if shown.truncated}
      <Button size="xs" variant="outline" class="self-start" onclick={() => (showAll = true)}>
        {t("runs.value.showAll", { size: formatSize(info.bytes) })}
      </Button>
    {/if}
  </div>
{/if}

<!-- Centered placeholder for a missing or withheld value. -->
{#snippet emptyState(Icon: typeof InfoIcon, message: string)}
  <div class="flex min-h-32 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
    <Icon size={28} weight="duotone" class="opacity-70" aria-hidden="true" />
    <p class="text-sm">{message}</p>
  </div>
{/snippet}
