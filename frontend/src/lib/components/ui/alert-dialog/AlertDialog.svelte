<script lang="ts">
import { tick } from "svelte";
import { Button } from "$lib/components/ui/button";
import { useI18n } from "$lib/kitI18n";
import {
  DEFAULT_DIALOG_TONE,
  DESTRUCTIVE_DIALOG_TONE,
  DIALOG_TONE_VAR,
  dialogBandBackground,
  dialogBandSeparator,
} from "$lib/ui/dialogTone";

interface Props {
  /** Whether the dialog is open. */
  open?: boolean;
  /** Dialog title. */
  title?: string;
  /** Dialog description/body text. */
  description?: string;
  /** Label for the confirm button. */
  confirmLabel?: string;
  /** Label for the cancel button. */
  cancelLabel?: string;
  /** Visual variant for the confirm button. */
  confirmVariant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  /** Called when the user confirms. */
  onConfirm?: () => void;
  /** Called when the user cancels or dismisses. */
  onCancel?: () => void;
}

let {
  open = false,
  title,
  description = "",
  confirmLabel,
  cancelLabel,
  confirmVariant = "destructive",
  onConfirm,
  onCancel,
}: Props = $props();

const i18n = useI18n();

/** Band color: red for destructive confirmations, else the page's tone (inherited CSS variable). */
let bandColor = $derived(
  confirmVariant === "destructive" ? DESTRUCTIVE_DIALOG_TONE : `var(${DIALOG_TONE_VAR}, ${DEFAULT_DIALOG_TONE})`,
);

let cancelBtnEl = $state<HTMLButtonElement | null>(null);

$effect(() => {
  if (open) {
    tick().then(() => cancelBtnEl?.focus());
  }
});

function handleBackdropClick(e: MouseEvent) {
  if (e.target === e.currentTarget) {
    onCancel?.();
  }
}

function handleKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    onCancel?.();
  }
}
</script>

{#if open}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
    role="dialog"
    aria-modal="true"
    aria-labelledby="alert-dialog-title"
    onclick={handleBackdropClick}
    onkeydown={handleKeydown}
  >
    <!-- text-left: the dialog may be rendered inside right-aligned content (e.g. a table actions cell). -->
    <div class="bg-background border border-border rounded-lg shadow-lg max-w-sm w-full mx-4 overflow-hidden text-left">
      <div
        class="px-4 py-2.5 border-b"
        style:background-color={dialogBandBackground(bandColor)}
        style:border-bottom-color={dialogBandSeparator(bandColor)}
        data-dialog-band
      >
        <h2 id="alert-dialog-title" class="text-sm font-semibold">{title ?? $i18n.t("common.areYouSure")}</h2>
      </div>
      {#if description}
        <p class="px-6 pt-4 text-sm text-muted-foreground">{description}</p>
      {/if}
      <div class="px-6 pt-4 pb-5 flex justify-end gap-2">
        <Button bind:ref={cancelBtnEl} size="sm" variant="outline" onclick={() => onCancel?.()}>
          {cancelLabel ?? $i18n.t("common.cancel")}
        </Button>
        <Button size="sm" variant={confirmVariant} onclick={() => onConfirm?.()}>
          {confirmLabel ?? $i18n.t("common.confirm")}
        </Button>
      </div>
    </div>
  </div>
{/if}
