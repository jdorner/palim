<script lang="ts">
/**
 * Renders the app-wide toasts from `$lib/toast.svelte` in the bottom-right
 * corner. Mounted once in `App.svelte`, above dialogs. Successes and infos are
 * announced politely; errors use `role="alert"`.
 */
import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import XIcon from "phosphor-svelte/lib/XIcon";
import { fly } from "svelte/transition";
import { t } from "$lib/i18n.svelte";
import { type ToastKind, toast } from "$lib/toast.svelte";

const KIND_CLASS: Record<ToastKind, string> = {
  success: "border-green-600/40 text-green-700 dark:border-green-400/40 dark:text-green-400",
  error: "border-destructive/50 text-destructive dark:border-red-400/50 dark:text-red-400",
  info: "border-border text-foreground",
};
</script>

<section
  class="pointer-events-none fixed bottom-4 right-4 z-[100] flex w-[calc(100vw-2rem)] max-w-sm flex-col items-end gap-2"
  aria-label={t("toast.region")}
  aria-live="polite"
>
  {#each toast.items as item (item.id)}
    <div
      class="pointer-events-auto flex w-full items-start gap-2 rounded-md border bg-background px-3 py-2 text-sm shadow-md {KIND_CLASS[
        item.kind
      ]}"
      role={item.kind === "error" ? "alert" : "status"}
      transition:fly={{ y: 8, duration: 150 }}
    >
      {#if item.kind === "success"}
        <CheckCircleIcon size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
      {:else if item.kind === "error"}
        <WarningIcon size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
      {:else}
        <InfoIcon size={16} class="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      {/if}
      <span class="min-w-0 flex-1 wrap-break-word">{item.message}</span>
      <button
        type="button"
        class="-mr-1 shrink-0 rounded p-0.5 opacity-60 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t("common.dismiss")}
        title={t("common.dismiss")}
        onclick={() => toast.dismiss(item.id)}
      >
        <XIcon size={14} aria-hidden="true" />
      </button>
    </div>
  {/each}
</section>
