<!--
  Renders the toasts from `$lib/toast.svelte`; mounted once in `App.svelte`. On
  phones they sit below the header, because the bottom holds the navigation and
  the pinned send button; on larger screens in the bottom-right corner.
-->
<script lang="ts">
import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import XIcon from "phosphor-svelte/lib/XIcon";
import type { Component } from "svelte";
import { fade } from "svelte/transition";
import { t } from "$app/i18n.svelte";
import { type ToastKind, toast } from "$lib/toast.svelte";

const KINDS: Record<ToastKind, { icon: Component; class: string }> = {
  success: {
    icon: CheckCircleIcon as Component,
    class: "border-green-600/40 text-green-700 dark:border-green-400/40 dark:text-green-400",
  },
  error: {
    icon: WarningIcon as Component,
    class: "border-destructive/50 text-destructive dark:border-red-400/50 dark:text-red-400",
  },
  info: { icon: InfoIcon as Component, class: "border-border text-foreground" },
};
</script>

<section
  class="pointer-events-none fixed inset-x-4 top-16 z-[100] flex flex-col items-end gap-2 sm:left-auto sm:top-auto sm:bottom-4 sm:w-96"
  aria-label={t("toast.region")}
  aria-live="polite"
>
  {#each toast.items as item (item.id)}
    {const kind = $derived(KINDS[item.kind])}
    <div
      class="pointer-events-auto flex w-full items-start gap-2 rounded-md border bg-background px-3 py-2 text-sm shadow-md {kind.class}"
      role={item.kind === "error" ? "alert" : "status"}
      transition:fade={{ duration: 150 }}
    >
      <kind.icon size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1 wrap-break-word">{item.message}</span>
      <button
        type="button"
        class="-mr-1 shrink-0 rounded p-0.5 opacity-60 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={t("toast.dismiss")}
        title={t("toast.dismiss")}
        onclick={() => toast.dismiss(item.id)}
      >
        <XIcon size={14} aria-hidden="true" />
      </button>
    </div>
  {/each}
</section>
