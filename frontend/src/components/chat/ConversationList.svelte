<script lang="ts">
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { tick } from "svelte";
import type { Conversation } from "$lib/chat/chatStore";
import { readState } from "$lib/chat/readState.svelte";
import IconAction from "$lib/components/IconAction.svelte";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";

interface Props {
  /** All conversations, expected sorted by most recent first. */
  conversations?: Conversation[];
  /** The currently active conversation ID. */
  activeId?: string | null;
  /** Whether the user may start, rename and delete conversations. */
  canWrite?: boolean;
  /** Callback when a conversation is selected. */
  onSelect?: (id: string) => void;
  /** Callback to create a new conversation. */
  onCreate?: () => void;
  /** Callback when a conversation is renamed. */
  onRename?: (id: string, title: string) => void;
  /** Callback when a conversation is deleted. */
  onDelete?: (id: string) => void;
}

let { conversations = [], activeId = null, canWrite = true, onSelect, onCreate, onRename, onDelete }: Props = $props();

let renamingId = $state<string | null>(null);
let renameValue = $state("");
let renameInputEl = $state<HTMLInputElement | undefined>(undefined);
let confirmDeleteId = $state<string | null>(null);

/** Starts inline rename for a conversation. */
function startRename(conv: Conversation) {
  renamingId = conv.id;
  renameValue = conv.title;
  tick().then(() => renameInputEl?.focus());
}

/** Commits the rename. */
function commitRename(conv: Conversation) {
  if (conv.title === renameValue) {
    renamingId = null;
    return;
  }

  if (renamingId && renameValue.trim()) {
    onRename?.(renamingId, renameValue.trim());
  }
  renamingId = null;
}

/** Handles keydown in the rename input. */
function handleRenameKeydown(e: KeyboardEvent, conv: Conversation) {
  if (e.key === "Enter") {
    e.preventDefault();
    commitRename(conv);
  } else if (e.key === "Escape") {
    renamingId = null;
  }
}

/** The title of the conversation pending deletion (for the dialog). */
let deleteTitle = $derived(
  confirmDeleteId ? (conversations.find((c) => c.id === confirmDeleteId)?.title ?? t("chat.thisConversation")) : "",
);
</script>

<div class="flex flex-col h-full border-r border-border bg-muted/30">
  {#if canWrite}
    <div class="p-4 border-b border-border">
      <Button size="sm" variant="outline" class="w-full" onclick={() => onCreate?.()}>
        <PlusIcon class="w-4 h-4 mr-1.5" aria-hidden="true" />
        {t("chat.newChatShort")}
      </Button>
    </div>
  {/if}

  <div class="flex-1 overflow-y-auto">
    {#if conversations.length === 0}
      <p class="text-xs text-muted-foreground text-center p-4">{t("chat.noConversations")}</p>
    {/if}

    {#each conversations as conv (conv.id)}
      <!-- biome-ignore lint/a11y/useSemanticElements: cannot use button element here due to nested rename/delete buttons inside -->
      <div
        role="button"
        tabindex="0"
        class="group flex items-center gap-1 min-h-11 px-3 py-2.5 text-sm cursor-pointer transition-colors
          {conv.id === activeId
          ? "bg-accent text-accent-foreground"
          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"}"
        onclick={() => onSelect?.(conv.id)}
        onkeydown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelect?.(conv.id);
          }
        }}
      >
        {#if renamingId === conv.id}
          <input
            bind:this={renameInputEl}
            type="text"
            bind:value={renameValue}
            onkeydown={(e) => handleRenameKeydown(e, conv)}
            onblur={() => commitRename(conv)}
            class="flex-1 min-w-0 bg-background border border-input rounded px-0 py-0 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
            aria-label={t("chat.renameConversation")}
          >
        {:else}
          <!-- svelte-ignore a11y_click_events_have_key_events -->
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <span
            class="flex-1 min-w-0 border border-transparent {readState.isUnread(conv.id, conv.updatedAt) &&
            conv.id !== activeId
              ? "font-bold text-foreground"
              : ""}"
            title={conv.title}
          >
            <span class="block truncate">{conv.title}</span>
          </span>

          {#if canWrite}
            <div
              class="items-center gap-0.5 shrink-0 {conv.id === activeId
                ? "flex"
                : "hidden group-hover:flex group-focus-within:flex"}"
            >
              <IconAction
                size="xs"
                icon={PencilSimpleIcon}
                label={t("chat.renameConversationNamed", { title: conv.title })}
                onclick={() => startRename(conv)}
              />
              <IconAction
                size="xs"
                tone="destructive"
                icon={TrashIcon}
                label={t("chat.deleteConversationNamed", { title: conv.title })}
                onclick={() => (confirmDeleteId = conv.id)}
              />
            </div>
          {/if}
        {/if}
      </div>
    {/each}
  </div>
</div>

<AlertDialog
  open={confirmDeleteId !== null}
  title={t("chat.deleteConversation")}
  description={t("chat.deleteConversationConfirm", { title: deleteTitle })}
  confirmLabel={t("common.delete")}
  cancelLabel={t("common.cancel")}
  confirmVariant="destructive"
  onConfirm={() => {
    if (confirmDeleteId) onDelete?.(confirmDeleteId);
    confirmDeleteId = null;
  }}
  onCancel={() => {
    confirmDeleteId = null;
  }}
/>
