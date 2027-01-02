<script lang="ts">
import ChatTextIcon from "phosphor-svelte/lib/ChatTextIcon";
import ListIcon from "phosphor-svelte/lib/ListIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import { onDestroy, onMount, untrack } from "svelte";
import { MediaQuery } from "svelte/reactivity";
import { connected } from "$lib/appStore";
import { chatStream } from "$lib/chat/chatStreamStore.svelte";
import { modelStore } from "$lib/chat/modelStore.svelte";
import IconAction from "$lib/components/IconAction.svelte";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { setCardNoteSink } from "$lib/present/cardNotes";
import { PERMISSIONS } from "$shared/auth";
import { navigate } from "../../router";
import PermissionNotice from "../common/PermissionNotice.svelte";
import ChatInput from "./ChatInput.svelte";
import ConversationList from "./ConversationList.svelte";
import MessageArea from "./MessageArea.svelte";

interface Props {
  conversationId?: string | null;
}

let { conversationId = null }: Props = $props();

const canWrite = $derived(identity.can("create", "Session"));

let chatInputRef = $state<ChatInput | undefined>(undefined);

// Actions on chat cards reach the agent with the next message.
setCardNoteSink((note) => chatStream.recordCardNote(note));

/**
 * Below `lg` the conversation list leaves the layout so the messages keep
 * their width; a header button opens it as an overlay over the chat.
 */
const narrowScreen = new MediaQuery("max-width: 1023.98px");
let listOpen = $state(false);
let listOverlay = $derived(narrowScreen.current && listOpen);

// Close the overlay when switching conversations and when the window becomes wide.
$effect(() => {
  void conversationId;
  void narrowScreen.current;
  listOpen = false;
});

let activeTitle = $derived(chatStream.conversations.find((c) => c.id === chatStream.activeConversationId)?.title ?? "");

// Only show streaming UI when the stream targets the currently viewed conversation
let isStreamingHere = $derived(chatStream.activeStreaming);

onMount(async () => {
  chatStream.chatVisible = true;
  await chatStream.loadConversations();
  if (conversationId) {
    await chatStream.selectConversation(conversationId);
  } else if (chatStream.conversations.length > 0 && chatStream.conversations[0]) {
    await chatStream.selectConversation(chatStream.conversations[0].id);
  }
});

onDestroy(() => {
  chatStream.chatVisible = false;
});

// Leave a conversation whose session was deleted elsewhere (another tab or device).
$effect(() => {
  const removed = chatStream.removedConversationId;
  if (!removed || removed !== conversationId) return;
  const next = chatStream.conversations[0];
  if (next) navigate("/chat/:conversationId", { params: { conversationId: next.id } });
  else navigate("/chat");
});

// Sync route param changes to the store. Reacts to the route only: a select
// that runs before its navigation lands (`onSelect`) must not see the old
// param and switch back to the previous conversation. `selectConversation`
// reads store state synchronously, so the whole call is untracked.
$effect(() => {
  const id = conversationId;
  untrack(() => {
    if (id && id !== chatStream.activeConversationId) chatStream.selectConversation(id);
  });
});

async function onCreate() {
  try {
    const id = await chatStream.handleCreate();
    navigate("/chat/:conversationId", { params: { conversationId: id } });
    chatInputRef?.focus();
  } catch (err) {
    console.error("Failed to create conversation:", err);
  }
}

async function onDelete(id: string) {
  try {
    const newId = await chatStream.handleDelete(id);
    if (newId) {
      navigate("/chat/:conversationId", { params: { conversationId: newId } });
    } else {
      navigate("/chat");
    }
  } catch (err) {
    console.error("Failed to delete conversation:", err);
  }
}

async function onSubmit(content: string) {
  const convId = await chatStream.handleSubmit(content);
  if (convId) {
    navigate("/chat/:conversationId", { params: { conversationId: convId } });
  }
}
</script>

<svelte:window
  onkeydown={(e) => {
    if (listOverlay && e.key === "Escape") listOpen = false;
  }}
/>

<div class="relative flex h-full border border-border rounded-lg overflow-hidden">
  {#if listOverlay}
    <button
      type="button"
      class="absolute inset-0 z-20 bg-black/40 cursor-default"
      tabindex="-1"
      aria-label={t("chat.hideConversations")}
      onclick={() => (listOpen = false)}
    ></button>
  {/if}

  <div
    class="w-56 shrink-0 {listOverlay
      ? "absolute inset-y-0 left-0 z-30 bg-background shadow-lg"
      : narrowScreen.current
        ? "hidden"
        : ""}"
  >
    <ConversationList
      {canWrite}
      conversations={chatStream.conversations}
      activeId={chatStream.activeConversationId}
      onSelect={(id) => {
        listOpen = false;
        chatStream.selectConversation(id);
        navigate("/chat/:conversationId", { params: { conversationId: id } });
      }}
      onCreate={() => {
        listOpen = false;
        onCreate();
      }}
      onRename={(id, title) => chatStream.handleRename(id, title)}
      {onDelete}
    />
  </div>

  <div class="flex-1 flex flex-col min-w-0">
    {#if narrowScreen.current}
      <div class="flex items-center gap-2 border-b border-border bg-muted/30 px-2 py-1.5">
        <Button
          size="icon"
          variant="ghost"
          class="size-9 text-muted-foreground"
          onclick={() => (listOpen = !listOpen)}
          title={t("chat.showConversations")}
          aria-label={t("chat.showConversations")}
          aria-expanded={listOpen}
        >
          <ListIcon size={20} aria-hidden="true" />
        </Button>
        <span class="flex-1 min-w-0 truncate text-sm font-medium" title={activeTitle}>{activeTitle}</span>
        {#if canWrite}
          <IconAction label={t("chat.newChat")} icon={PlusIcon} onclick={onCreate} />
        {/if}
      </div>
    {/if}

    {#if chatStream.activeConversationId || isStreamingHere}
      <MessageArea
        messages={chatStream.messages}
        streamingMessage={chatStream.streamingMessage}
        error={chatStream.error}
        contextWindow={modelStore.contextWindow}
        disabled={!$connected}
        disconnected={!$connected}
        onRetry={canWrite ? () => chatStream.handleRetry() : undefined}
        onRegenerate={canWrite ? (msg) => chatStream.handleRegenerate(msg) : undefined}
        onDeleteMessage={canWrite ? (msg) => chatStream.handleDeleteMessage(msg) : undefined}
        onEditMessage={canWrite ? (msg, content) => chatStream.handleEditMessage(msg, content) : undefined}
      />

      {#if canWrite}
        <ChatInput
          bind:this={chatInputRef}
          disabled={isStreamingHere || !$connected}
          streaming={isStreamingHere}
          onsubmit={onSubmit}
          oncancel={() => chatStream.handleCancel()}
        />
      {:else}
        <PermissionNotice needs={[PERMISSIONS.CHAT_WRITE]} class="m-4" />
      {/if}
    {:else}
      <div class="flex-1 flex items-center justify-center">
        <div class="text-center text-muted-foreground space-y-3">
          <ChatTextIcon class="w-12 h-12 mx-auto opacity-50" aria-hidden="true" />
          {#if canWrite}
            <p class="text-sm">{t("chat.emptyHint")}</p>
            <Button variant="link" size="sm" onclick={onCreate}>
              {t("chat.newChat")}
            </Button>
          {:else}
            <PermissionNotice needs={[PERMISSIONS.CHAT_WRITE]} />
          {/if}
        </div>
      </div>
    {/if}
  </div>
</div>
