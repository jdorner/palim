<script lang="ts">
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { authFetch } from "$lib/auth";
import IconAction from "$lib/components/IconAction.svelte";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";
import { toast } from "$lib/toast.svelte";
import { responseError } from "$lib/utils";
import type { DeletionQuestion } from "$lib/workflows/workflowDeletion";

/**
 * Delete action for a list row (job, run, workflow, schedule, ...): asks for
 * confirmation, then sends DELETE to its endpoint. A refusal is shown next to the button,
 * with the server's reason as tooltip.
 */
interface Props {
  /** Delete endpoint, e.g. `/api/jobs/:id` or `/ext/workflows/runs/:id`. */
  url: string;
  /** Confirmation dialog title. */
  confirmTitle: string;
  /**
   * Confirmation dialog text. A function is asked on every click; when it says
   * that the deletion is not possible, a toast shows its text and no dialog opens.
   */
  confirmMessage: string | (() => Promise<DeletionQuestion>);
  /** Button size. */
  size?: "xs" | "sm";
  /**
   * Show only a muted red trash icon (full red on hover) with the label as tooltip,
   * for dense lists where a red button per row would dominate.
   */
  iconOnly?: boolean;
  /** Called after the deletion succeeded. */
  onDeleted?: () => void | Promise<void>;
}

let { url, confirmTitle, confirmMessage, size = "sm", iconOnly = false, onDeleted }: Props = $props();

let confirming = $state(false);
let message = $state("");
let deleting = $state(false);
let failure = $state<string | null>(null);

async function ask() {
  const question =
    typeof confirmMessage === "string" ? { text: confirmMessage, possible: true } : await confirmMessage();
  if (!question.possible) {
    toast.error(question.text);
    return;
  }
  message = question.text;
  confirming = true;
}

async function remove() {
  confirming = false;
  deleting = true;
  failure = null;
  try {
    const res = await authFetch(url, { method: "DELETE" });
    if (!res.ok) throw new Error(await responseError(res));
    await onDeleted?.();
  } catch (err) {
    failure = err instanceof Error ? err.message : String(err);
  } finally {
    deleting = false;
  }
}
</script>

{#if failure}
  <span class="text-xs text-destructive" title={failure}>{t("common.deleteFailed")}</span>
{/if}
{#if iconOnly}
  <IconAction
    label={deleting ? t("common.deleting") : t("common.delete")}
    icon={TrashIcon}
    tone="destructive"
    {size}
    disabled={deleting}
    onclick={ask}
  />
{:else}
  <Button
    {size}
    variant="destructive-outline"
    disabled={deleting}
    onclick={(e: Event) => {
      e.stopPropagation();
      void ask();
    }}
  >
    <TrashIcon size={14} class="mr-1.5" aria-hidden="true" />
    {deleting ? t("common.deleting") : t("common.delete")}
  </Button>
{/if}

<AlertDialog
  open={confirming}
  title={confirmTitle}
  description={message}
  confirmLabel={t("common.delete")}
  cancelLabel={t("common.cancel")}
  confirmVariant="destructive"
  onConfirm={remove}
  onCancel={() => {
    confirming = false;
  }}
/>
