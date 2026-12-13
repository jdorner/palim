<script lang="ts">
import XIcon from "phosphor-svelte/lib/XIcon";
import type { Component, Snippet } from "svelte";
import { tick } from "svelte";
import { useI18n } from "$lib/kitI18n";
import {
  DEFAULT_DIALOG_TONE,
  DIALOG_TONE_VAR,
  dialogBandBackground,
  dialogBandSeparator,
  dialogToneColor,
} from "$lib/ui/dialogTone";
import { cn } from "$lib/utils";

interface Props {
  /** Whether the dialog is open. */
  open?: boolean;
  /** Dialog title. */
  title: string;
  /** Optional muted text below the title. */
  description?: string;
  /**
   * Header color as a Tailwind text color class (`"text-violet-500 dark:text-violet-300"`),
   * e.g. the color of the object the dialog is about. Defaults to the page's tone.
   */
  tone?: string;
  /** Optional icon shown in a tile before the title. */
  icon?: Component;
  /** Extra classes for the panel (e.g. a wider max-width). */
  class?: string;
  /** Called when the user dismisses the dialog (Escape, backdrop click, or the close button). */
  onClose?: () => void;
  /** Called on Ctrl/Cmd+S or Ctrl/Cmd+Enter inside the dialog. */
  onSave?: () => void;
  /** Dialog body. */
  children?: Snippet;
  /** Action row, rendered right-aligned below the body. */
  footer?: Snippet;
}

let {
  open = false,
  title,
  description,
  tone,
  icon: Icon,
  class: className,
  onClose,
  onSave,
  children,
  footer,
}: Props = $props();

const i18n = useI18n();

/** Tone color: the explicit tone, else the page's tone (inherited CSS variable), else slate. */
let bandColor = $derived(dialogToneColor(tone) ?? `var(${DIALOG_TONE_VAR}, ${DEFAULT_DIALOG_TONE})`);

let panelEl = $state<HTMLDivElement | undefined>(undefined);
const titleId = `dialog-title-${Math.random().toString(36).slice(2, 9)}`;

$effect(() => {
  if (open) {
    tick().then(() => {
      const first = panelEl?.querySelector<HTMLElement>(
        "input:not([disabled]), textarea, select, button:not([disabled]):not([data-dialog-close])",
      );
      first?.focus();
    });
  }
});

function handleBackdropClick(e: MouseEvent) {
  if (e.target === e.currentTarget) onClose?.();
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") onClose?.();
  if (onSave && (e.key === "s" || e.key === "Enter") && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    onSave();
  }
}
</script>

{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
    role="dialog"
    aria-modal="true"
    aria-labelledby={titleId}
    onclick={handleBackdropClick}
    onkeydown={handleKeydown}
  >
    <div
      bind:this={panelEl}
      data-dialog-panel
      class={cn(
        "bg-background border border-border rounded-lg shadow-lg w-full max-w-md max-h-full flex flex-col overflow-hidden",
        className,
      )}
    >
      <div
        class="shrink-0 flex items-center gap-3 px-4 py-2.5 border-b"
        style:background-color={dialogBandBackground(bandColor)}
        style:border-bottom-color={dialogBandSeparator(bandColor)}
        data-dialog-band
      >
        {#if Icon}
          <span class="flex shrink-0" style:color={bandColor}>
            <Icon size={18} weight="bold" aria-hidden="true" />
          </span>
        {/if}
        <div class="flex-1 min-w-0 flex flex-col leading-tight">
          <h2 id={titleId} class="text-sm font-semibold truncate">{title}</h2>
          {#if description}
            <p class="text-[11px] text-muted-foreground">{description}</p>
          {/if}
        </div>
        {#if onClose}
          <button
            type="button"
            aria-label={$i18n.t("common.close")}
            data-dialog-close
            onclick={onClose}
            class="-mr-1 shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-foreground/10 hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon size={16} weight="bold" aria-hidden="true" />
          </button>
        {/if}
      </div>
      <div class="px-6 pt-4 pb-2 overflow-y-auto space-y-4">{@render children?.()}</div>
      {#if footer}
        <div class="px-6 pt-3 pb-5 flex flex-wrap justify-end gap-2">{@render footer()}</div>
      {/if}
    </div>
  </div>
{/if}
