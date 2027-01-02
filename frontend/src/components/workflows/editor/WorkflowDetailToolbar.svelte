<script lang="ts">
import { DropdownMenu } from "bits-ui";
import ArrowUUpLeftIcon from "phosphor-svelte/lib/ArrowUUpLeftIcon";
import ArrowUUpRightIcon from "phosphor-svelte/lib/ArrowUUpRightIcon";
import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import CaretDownIcon from "phosphor-svelte/lib/CaretDownIcon";
import DotsThreeVerticalIcon from "phosphor-svelte/lib/DotsThreeVerticalIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlayIcon from "phosphor-svelte/lib/PlayIcon";
import SealCheckIcon from "phosphor-svelte/lib/SealCheckIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { authFetch } from "$lib/auth";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { buttonVariants } from "$lib/components/ui/button/button.svelte";
/**
 * Header bar of the workflow detail page: back button, title, and the
 * mode-dependent actions (Undo/Redo/Save/Cancel in edit mode; Edit/Run (with an
 * optional payload)/Delete otherwise,
 * collapsing into a dropdown on narrow screens). Owns the delete confirmation
 * dialog and shows a failed deletion next to the actions.
 */
import { t } from "$lib/i18n.svelte";
import { toast } from "$lib/toast.svelte";
import { describeWorkflowDeletion } from "$lib/workflows/workflowDeletion";
import { navigate } from "../../../router";

interface Props {
  /** Workflow name shown as the title. */
  name: string;
  /** Optional description shown next to the title in view mode. */
  description?: string;
  /** Optional group shown as a badge next to the title in view mode. */
  group?: string;
  /** Whether the page is in edit mode. */
  editMode: boolean;
  /** Whether a save is in flight. */
  saving: boolean;
  /** Whether a run start is in flight (disables the Run actions). */
  starting?: boolean;
  /** Whether the Save button is disabled. */
  saveDisabled: boolean;
  /** Whether there is a draft change to undo. */
  canUndo: boolean;
  /** Whether there is an undone draft change to redo. */
  canRedo: boolean;
  /** Undo the last draft change. */
  onUndo: () => void;
  /** Redo the last undone draft change. */
  onRedo: () => void;
  /** Save the edit draft. */
  onSave: () => void;
  /** Leave edit mode, discarding changes. */
  onCancelEdit: () => void;
  /** Enter edit mode; omit it to hide the Edit action from users who may not save. */
  onEdit?: () => void;
  /**
   * Whether a run asks for a payload first: Run then opens the payload dialog,
   * and the menu offers a run without payload instead of one with.
   */
  asksForPayload?: boolean;
  /** Whether the user may start runs; the Run actions are hidden otherwise. */
  canRun?: boolean;
  /** Why Run is disabled; undefined when it is not. */
  runBlocked?: string;
  /** Approves the pending change and runs it; omit it when there is none or the user may not approve. */
  onApproveAndRun?: () => void;
  /** Start a workflow run. */
  onRun: () => void;
  /** Open the dialog that starts a run with a JSON payload. */
  onRunWithPayload: () => void;
  /**
   * Delete the workflow (after confirmation); rejects with the reason when the deletion fails.
   * Omit it to hide the Delete action, e.g. on the Runs tab, where it would sit next to the
   * per-run Delete buttons and could be mistaken for one of them.
   */
  onDelete?: () => Promise<void>;
}

let {
  name,
  description,
  group,
  editMode,
  saving,
  starting = false,
  saveDisabled,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onSave,
  onCancelEdit,
  onEdit,
  canRun = true,
  asksForPayload = false,
  runBlocked,
  onApproveAndRun,
  onRun,
  onRunWithPayload,
  onDelete,
}: Props = $props();

const menuItemClass =
  "flex items-center gap-2 px-2 py-1.5 text-sm rounded-sm cursor-pointer outline-none data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-50 data-disabled:cursor-default";

/** Text of the open delete dialog, or null while it is closed. */
let deleteMessage = $state<string | null>(null);
let deleting = $state(false);
let deleteFailure = $state<string | null>(null);

async function askDelete() {
  const question = await describeWorkflowDeletion(authFetch, name);
  if (question.possible) deleteMessage = question.text;
  else toast.error(question.text);
}

async function confirmDelete() {
  deleteMessage = null;
  deleting = true;
  deleteFailure = null;
  try {
    await onDelete?.();
  } catch (err) {
    deleteFailure = err instanceof Error ? err.message : String(err);
  } finally {
    deleting = false;
  }
}

// A closing menu returns focus to its trigger. When the item opens a
// dialog, that would pull focus out of the dialog right after it focused its
// field, so the menu skips the return for that one close.
let openingDialog = false;

function selectRunWithPayload() {
  openingDialog = true;
  onRunWithPayload();
}

function selectApproveAndRun() {
  openingDialog = true;
  onApproveAndRun?.();
}

/** Run: opens the payload dialog when the workflow asks for one, else starts at once. */
function runPrimary() {
  if (asksForPayload) onRunWithPayload();
  else onRun();
}

/** The menu's run entry: the way the Run button does not take. */
function runAlternative() {
  if (asksForPayload) onRun();
  else selectRunWithPayload();
}

/** Run's label; an ellipsis marks that a dialog asks for the payload first. */
const primaryRunLabel = $derived(asksForPayload ? t("workflows.runWorkflowWithPayload") : t("workflows.runWorkflow"));

function keepDialogFocus(e: Event) {
  if (!openingDialog) return;
  openingDialog = false;
  e.preventDefault();
}
</script>

{#snippet approveAndRunItem()}
  {#if onApproveAndRun}
    <DropdownMenu.Item class={menuItemClass} disabled={starting} onSelect={selectApproveAndRun}>
      <SealCheckIcon size={14} aria-hidden="true" />
      {t("workflows.approveChangeAndRun")}
    </DropdownMenu.Item>
  {/if}
{/snippet}

<div class="flex items-center justify-between gap-2 mb-4 shrink-0">
  <div class="flex items-center gap-3 min-w-0">
    <Button
      size="sm"
      variant="outline"
      onclick={() => {
        navigate("/workflows");
      }}
    >
      &laquo;&nbsp;{t("common.back")}
    </Button>
    <h2 class="text-lg font-semibold truncate">{name}</h2>
    {#if !editMode && group}
      <Badge variant="secondary" class="shrink-0 font-normal" title={t("workflows.group")}>{group}</Badge>
    {/if}
    {#if !editMode && description}
      <span class="hidden md:inline text-sm text-muted-foreground truncate">{description}</span>
    {/if}
  </div>
  <div class="flex items-center gap-2 shrink-0">
    {#if editMode}
      <Button
        size="sm"
        variant="ghost"
        class="min-w-0! w-9! p-0!"
        onclick={onUndo}
        disabled={!canUndo}
        title={t("workflows.undoTitle")}
        aria-label={t("workflows.undo")}
      >
        <ArrowUUpLeftIcon size={16} aria-hidden="true" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        class="min-w-0! w-9! p-0!"
        onclick={onRedo}
        disabled={!canRedo}
        title={t("workflows.redoTitle")}
        aria-label={t("workflows.redo")}
      >
        <ArrowUUpRightIcon size={16} aria-hidden="true" />
      </Button>
      <Button size="sm" variant="default" onclick={onSave} disabled={saveDisabled}>
        {#if saving}
          {t("common.saving")}
        {:else}
          {t("common.save")}
        {/if}
      </Button>
      <Button size="sm" variant="outline" onclick={onCancelEdit}>{t("common.cancel")}</Button>
    {:else}
      {#if deleteFailure}
        <span class="text-xs text-destructive" title={deleteFailure}>{t("common.deleteFailed")}</span>
      {/if}
      <!-- Wide: full inline buttons -->
      <div class="hidden xl:flex items-center gap-2">
        {#if onEdit}
          <Button size="sm" variant="outline" onclick={onEdit}>
            <PencilSimpleIcon size={14} class="mr-1.5" aria-hidden="true" />
            {t("common.edit")}
          </Button>
        {/if}
        {#if canRun}
          <div class="flex items-center">
            <Button
              size="sm"
              variant="default"
              class="text-nowrap rounded-r-none"
              disabled={starting || runBlocked !== undefined}
              title={runBlocked}
              onclick={runPrimary}
            >
              <PlayIcon size={14} class="mr-1.5" aria-hidden="true" />
              {starting ? t("workflows.runStarting") : primaryRunLabel}
            </Button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                class={`${buttonVariants({ variant: "default", size: "sm" })} min-w-0! w-8! p-0! rounded-l-none border-l border-primary-foreground/25`}
                aria-label={t("workflows.runOptions")}
                disabled={starting || runBlocked !== undefined}
              >
                <CaretDownIcon size={12} aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  onCloseAutoFocus={keepDialogFocus}
                  class="z-9999 min-w-40 rounded-md border border-border bg-background p-1 shadow-lg"
                >
                  <DropdownMenu.Item class={menuItemClass} onSelect={runAlternative}>
                    {#if asksForPayload}
                      <PlayIcon size={14} aria-hidden="true" />
                      {t("workflows.runWithoutPayload")}
                    {:else}
                      <BracketsCurlyIcon size={14} aria-hidden="true" />
                      {t("workflows.runWithPayload")}
                    {/if}
                  </DropdownMenu.Item>
                  {@render approveAndRunItem()}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        {/if}
        {#if onDelete}
          <Button size="sm" variant="destructive-outline" disabled={deleting} onclick={askDelete}>
            <TrashIcon size={14} class="mr-1.5" aria-hidden="true" />
            {deleting ? t("common.deleting") : t("common.delete")}
          </Button>
        {/if}
      </div>

      <!-- Narrow: primary action stays inline, the rest collapse into a menu -->
      <div class="flex xl:hidden items-center gap-2">
        {#if canRun}
          <Button
            size="sm"
            variant="default"
            class="text-nowrap"
            disabled={starting || runBlocked !== undefined}
            title={runBlocked}
            onclick={runPrimary}
          >
            <PlayIcon size={14} class="mr-1.5" aria-hidden="true" />
            {starting ? t("workflows.runStarting") : primaryRunLabel}
          </Button>
        {/if}
        {#if canRun || onEdit || onDelete}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger
              class={`${buttonVariants({ variant: "outline", size: "sm" })} min-w-0! w-10! p-0! shrink-0`}
              aria-label={t("workflows.moreActions")}
            >
              <DotsThreeVerticalIcon size={16} aria-hidden="true" />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content
                align="end"
                sideOffset={4}
                onCloseAutoFocus={keepDialogFocus}
                class="z-9999 min-w-40 rounded-md border border-border bg-background p-1 shadow-lg"
              >
                {#if canRun}
                  <DropdownMenu.Item
                    class={menuItemClass}
                    disabled={starting || runBlocked !== undefined}
                    onSelect={runAlternative}
                  >
                    {#if asksForPayload}
                      <PlayIcon size={14} aria-hidden="true" />
                      {t("workflows.runWithoutPayload")}
                    {:else}
                      <BracketsCurlyIcon size={14} aria-hidden="true" />
                      {t("workflows.runWithPayload")}
                    {/if}
                  </DropdownMenu.Item>
                  {@render approveAndRunItem()}
                {/if}
                {#if onEdit}
                  <DropdownMenu.Item class={menuItemClass} onSelect={onEdit}>
                    <PencilSimpleIcon size={14} aria-hidden="true" />
                    {t("common.edit")}
                  </DropdownMenu.Item>
                {/if}
                {#if onDelete}
                  <DropdownMenu.Separator class="my-1 h-px bg-border" />
                  <DropdownMenu.Item
                    class="flex items-center gap-2 px-2 py-1.5 text-sm rounded-sm cursor-pointer outline-none text-destructive data-highlighted:bg-destructive/10 data-disabled:opacity-50 data-disabled:cursor-default"
                    disabled={deleting}
                    onSelect={askDelete}
                  >
                    <TrashIcon size={14} aria-hidden="true" />
                    {t("common.delete")}
                  </DropdownMenu.Item>
                {/if}
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        {/if}
      </div>
    {/if}
  </div>
</div>

<AlertDialog
  open={deleteMessage !== null}
  title={t("workflows.deleteTitle")}
  description={deleteMessage ?? ""}
  confirmLabel={t("common.delete")}
  cancelLabel={t("common.cancel")}
  confirmVariant="destructive"
  onConfirm={confirmDelete}
  onCancel={() => {
    deleteMessage = null;
  }}
/>
