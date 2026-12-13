<script lang="ts">
import { Tooltip } from "bits-ui";
import ChatTextIcon from "phosphor-svelte/lib/ChatTextIcon";
import ClockIcon from "phosphor-svelte/lib/ClockIcon";
import EyeIcon from "phosphor-svelte/lib/EyeIcon";
import FlowArrowIcon from "phosphor-svelte/lib/FlowArrowIcon";
import GearIcon from "phosphor-svelte/lib/GearIcon";
import LinkIcon from "phosphor-svelte/lib/LinkIcon";
import PlugIcon from "phosphor-svelte/lib/PlugIcon";
import PlugsConnectedIcon from "phosphor-svelte/lib/PlugsConnectedIcon";
import TrayIcon from "phosphor-svelte/lib/TrayIcon";
import UsersIcon from "phosphor-svelte/lib/UsersIcon";
import { Router } from "sv-router";
import { type Component, onDestroy, onMount } from "svelte";
import { get } from "svelte/store";
import {
  connected,
  extensionUpdateCount,
  fetchFileWatcherCount,
  fetchWebhookCount,
  fetchWorkflowCount,
  hasConnected,
  jobs,
  schedules,
} from "$lib/appStore";
import { registerClearIdentity, registerDisconnect } from "$lib/auth";
import { chatStream } from "$lib/chat/chatStreamStore.svelte";
import { readState } from "$lib/chat/readState.svelte";
import { connectionManager } from "$lib/connections/connectionStore.svelte";
import { dispatchExtensionUiEvent } from "$lib/extensions/extensionHost";
import { planLifecycleRefresh } from "$lib/extensions/extensionLifecycle";
import {
  extensionNavItems,
  extensions,
  fetchBadgesForExtensions,
  fetchExtensions,
} from "$lib/extensions/extensionStore";
import { i18n, t, tx } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { provideI18n } from "$lib/kitI18n";
import { notifyConnectionsChanged } from "$lib/present/setupCards";
import { notifyWebhooksChanged } from "$lib/present/triggerCards";
import { dialogToneColor } from "$lib/ui/dialogTone";
import { resolveIcon } from "$lib/ui/iconRegistry";
import { automationStyle } from "$lib/utils";
import { workflowStore } from "$lib/workflows/runs/workflowRunStore.svelte";
import type { ExtensionLifecycleEvent } from "$shared/extensions";
import { resolveLocale } from "$shared/i18n";
import type { WebSocketMessage } from "$shared/websocket";
import ConnectionError from "./components/layout/ConnectionError.svelte";
import ConnectionStatus from "./components/layout/ConnectionStatus.svelte";
import PortalAccountNotice from "./components/layout/PortalAccountNotice.svelte";
import Sidebar from "./components/layout/Sidebar.svelte";
import ThemeToggle from "./components/layout/ThemeToggle.svelte";
import Toaster from "./components/layout/Toaster.svelte";
import UserMenu from "./components/layout/UserMenu.svelte";
import { navigate, pathname } from "./router";

// Wire up the disconnect callback so auth.ts can close the WebSocket on logout
registerDisconnect(() => connectionManager.disconnect());
// Clear identity state on logout (avoids a circular import via a callback seam).
registerClearIdentity(() => identity.clear());

// Register the message handler before connecting
connectionManager.onMessage(handleMessage);

// Kit components read translations from context (shared with extension pages).
provideI18n(i18n.store());

// Follow the signed-in user's language preference, else the browser language.
// Extension catalogs need a token, so they load once the identity is known.
let preferredLocale = $derived(resolveLocale(identity.user?.locale, navigator.languages));
let isAuthenticated = $derived(identity.isAuthenticated);
$effect(() => {
  i18n.setLocale(preferredLocale, { extensions: isAuthenticated });
});

function handleMessage(message: WebSocketMessage) {
  switch (message.type) {
    case "initial_state":
      jobs.set(message.jobs);
      // Sent on every (re)connect: catch up on chat sessions changed meanwhile.
      void chatStream.syncConversations();
      break;
    case "job_added":
      jobs.update((prev) => {
        const filtered = prev.filter((j) => j.id !== message.job.id);
        return [...filtered, message.job];
      });
      break;
    case "job_updated":
      jobs.update((prev) => prev.map((j) => (j.id === message.job.id ? message.job : j)));
      break;
    case "job_removed":
      jobs.update((prev) => prev.filter((j) => j.id !== message.jobId));
      break;
    case "job_log":
      jobs.update((prev) =>
        prev.map((j) => (j.id === message.jobId ? { ...j, logs: [...(j.logs || []), message.log] } : j)),
      );
      break;
    case "schedules_updated":
      schedules.set(message.schedules);
      break;
    case "chat_event":
      chatStream.handleChatEvent(message);
      break;
    case "approval_request":
      chatStream.handleApprovalRequest(message);
      break;
    case "session_changed":
      void chatStream.handleSessionChanged(message);
      break;
    case "webhooks_reload":
      fetchWebhookCount();
      notifyWebhooksChanged();
      break;
    case "filewatcher_reload":
      fetchFileWatcherCount();
      break;
    case "workflow_started":
    case "workflow_step_started":
    case "workflow_step_completed":
    case "workflow_step_dead":
    case "workflow_step_failed":
    case "workflow_step_waiting":
    case "workflow_step_resumed":
    case "workflow_completed":
    case "workflow_failed":
    case "workflow_run_removed":
      workflowStore.handleEvent(message);
      break;
    case "workflow_reload":
    case "workflow_deleted":
      workflowStore.handleEvent(message);
      fetchWorkflowCount();
      break;
    case "extension_ui_event":
      dispatchExtensionUiEvent(message);
      // The extension hub's nav badge counts available updates.
      if (message.extension === "extension-hub" && message.event === "updates_changed") {
        extensionUpdateCount.set((message.data as { count?: number } | undefined)?.count ?? 0);
      }
      break;
    case "extension_schemas_changed":
      fetchExtensions();
      if (message.name === "connections") notifyConnectionsChanged();
      break;
    case "extension_lifecycle":
      queueLifecycleRefresh(message);
      break;
    default:
      console.warn("Unknown message type:", message);
  }
}

/** Lifecycle events arrive in bursts (an update sends four); they share one refresh. */
const LIFECYCLE_COALESCE_MS = 50;
let pendingLifecycle: ExtensionLifecycleEvent[] = [];
let lifecycleTimer: ReturnType<typeof setTimeout> | null = null;

function queueLifecycleRefresh(event: ExtensionLifecycleEvent) {
  pendingLifecycle.push(event);
  lifecycleTimer ??= setTimeout(flushLifecycleRefresh, LIFECYCLE_COALESCE_MS);
}

async function flushLifecycleRefresh() {
  const plan = planLifecycleRefresh(pendingLifecycle);
  pendingLifecycle = [];
  lifecycleTimer = null;
  if (plan.reloadCatalogs) i18n.reloadExtensions();
  await fetchExtensions();
  fetchBadgesForExtensions(plan.badgeExtensions);
  if (plan.deactivated.size === 0) return;
  // Leave the routes of an extension that was just deactivated.
  const currentPath = get(pathname);
  for (const ext of get(extensions)) {
    if (!plan.deactivated.has(ext.name) || !ext.ui?.navigation) continue;
    if (ext.ui.navigation.some((nav) => currentPath === nav.route || currentPath.startsWith(`${nav.route}/`))) {
      navigate("/");
      return;
    }
  }
}

onMount(() => {
  if ($pathname !== "/login") {
    connectionManager.connect();
  }
});

onDestroy(() => {
  if (lifecycleTimer) clearTimeout(lifecycleTimer);
  connectionManager.disconnect();
});

let isLoginPage = $derived($pathname === "/login");
// Portal accounts only use the portal; the server refuses this UI's APIs and socket.
let isPortalAccount = $derived(identity.user?.kind === "portal");
let isChat = $derived($pathname === "/" || $pathname === "/chat" || $pathname.startsWith("/chat/"));
let isExtensionPage = $derived($pathname.startsWith("/ext-page/"));
let isFullHeight = $derived(isChat || isExtensionPage);

// Connect when navigating away from login (after successful login),
// disconnect when navigating to login (logout).
$effect(() => {
  if (isLoginPage || isPortalAccount) {
    connectionManager.disconnect();
  } else {
    connectionManager.connect();
    // Ensure the identity (user + ability) is loaded for UI gating. Safe to call
    // repeatedly; it no-ops the network only when already authenticated.
    if (!identity.isAuthenticated) {
      identity.refresh();
    }
  }
});

// Scope client-side chat history to the logged-in user; resets on logout/user switch.
let currentUserId = $derived(identity.user?.id ?? null);
$effect(() => {
  chatStream.setUser(currentUserId);
});

let initialGracePeriod = $state(true);
$effect(() => {
  const timer = setTimeout(() => {
    initialGracePeriod = false;
  }, 500);
  return () => clearTimeout(timer);
});
let showConnectionError = $derived(
  !$connected && !$hasConnected && !isLoginPage && !isPortalAccount && !initialGracePeriod,
);

let hasUnreadChats = $derived(chatStream.conversations.some((c) => readState.isUnread(c.id, c.updatedAt)));

/** Header icon and label for built-in pages, matched in order against the current path. */
const PAGE_HEADERS: Array<{ match: (path: string) => boolean; icon: Component; label: string; color: string }> =
  $derived([
    {
      match: (p) => p === "/schedules" || p.startsWith("/schedules/"),
      icon: ClockIcon,
      label: t("nav.schedules"),
      color: automationStyle("schedule").color,
    },
    {
      match: (p) => p === "/" || p === "/chat" || p.startsWith("/chat/"),
      icon: ChatTextIcon,
      label: t("nav.chat"),
      color: automationStyle("chat").color,
    },
    {
      match: (p) => p === "/webhooks" || p.startsWith("/webhooks/"),
      icon: LinkIcon,
      label: t("nav.webhooks"),
      color: automationStyle("webhook").color,
    },
    {
      match: (p) => p === "/filewatchers" || p.startsWith("/filewatchers/"),
      icon: EyeIcon,
      label: t("nav.fileWatchers"),
      color: automationStyle("filewatcher").color,
    },
    {
      match: (p) => p.startsWith("/workflows"),
      icon: FlowArrowIcon,
      label: t("nav.workflows"),
      color: automationStyle("workflow").color,
    },
    { match: (p) => p === "/settings", icon: GearIcon, label: t("nav.settings"), color: "" },
    { match: (p) => p === "/users", icon: UsersIcon, label: t("nav.usersAndRoles"), color: "" },
    { match: (p) => p === "/connections", icon: PlugsConnectedIcon, label: t("nav.connections"), color: "" },
    { match: (p) => p === "/mcp", icon: PlugIcon, label: t("nav.mcpServers"), color: automationStyle("mcp").color },
  ]);

let pageHeader = $derived(PAGE_HEADERS.find((h) => h.match($pathname)));

/** Current extension nav item (when on an extension page); the longest matching route wins. */
let currentExtNavItem = $derived.by(() => {
  if (!isExtensionPage) return null;
  const path = $pathname.split("?")[0] ?? "";
  return (
    $extensionNavItems
      .filter((item) => path === item.route || path.startsWith(`${item.route}/`))
      .sort((a, b) => b.route.length - a.route.length)[0] ?? null
  );
});

/** Header color for dialogs on the current page: the color of its section icon. */
let pageDialogTone = $derived(dialogToneColor(pageHeader?.color ?? currentExtNavItem?.iconColor));

/** Title of the current extension page, for pages without a navigation entry. */
let currentExtPageTitle = $derived.by(() => {
  if (!isExtensionPage) return null;
  const [, , extName, pageId] = ($pathname.split("?")[0] ?? "").split("/");
  if (!extName) return null;
  const pages = $extensions.find((e) => e.name === extName)?.ui?.pages ?? [];
  const page = pageId ? pages.find((p) => p.id === pageId) : pages[0];
  return page ? tx(extName, `pages.${page.id}.title`, page.title) : null;
});
</script>

<Tooltip.Provider delayDuration={0}>
  {#if isPortalAccount && !isLoginPage}
    <PortalAccountNotice />
  {:else if showConnectionError}
    <ConnectionError />
  {:else}
    <div class={isLoginPage ? "min-h-screen" : `flex ${isFullHeight ? "h-screen overflow-hidden" : "min-h-screen"}`}>
      {#if !isLoginPage}
        <Sidebar jobCount={$jobs.length} scheduleCount={$schedules.length} {hasUnreadChats} />
      {/if}

      <div
        class={isLoginPage ? "" : `flex-1 min-w-0 p-6 ${isFullHeight ? "flex flex-col overflow-hidden" : ""}`}
        style:--dialog-tone={pageDialogTone}
      >
        {#if !isLoginPage}
          <header class="flex items-center justify-between gap-3 mb-6">
            <h1 class="text-2xl font-bold flex items-center gap-2 pl-0.5 min-w-0">
              {#if pageHeader}
                <pageHeader.icon class="w-6 h-6 shrink-0 {pageHeader.color}" aria-hidden="true" />
                <span class="truncate" title={pageHeader.label}>{pageHeader.label}</span>
              {:else if isExtensionPage && currentExtNavItem}
                {@const IconComponent = resolveIcon(currentExtNavItem.icon)}
                {#if IconComponent}
                  <IconComponent class="w-6 h-6 shrink-0 {currentExtNavItem.iconColor ?? ""}" aria-hidden="true" />
                {/if}
                {@const label = tx(
                  currentExtNavItem.extensionName,
                  `nav.${currentExtNavItem.route}`,
                  currentExtNavItem.label,
                )}
                <span class="truncate" title={label}>{label}</span>
              {:else if isExtensionPage && currentExtPageTitle}
                <span class="truncate" title={currentExtPageTitle}>{currentExtPageTitle}</span>
              {:else}
                <TrayIcon class="w-6 h-6 shrink-0" aria-hidden="true" />
                <span class="truncate" title={t("nav.jobQueues")}>{t("nav.jobQueues")}</span>
              {/if}
            </h1>
            <div class="flex items-center gap-3 shrink-0">
              <ConnectionStatus connected={$connected} />
              <ThemeToggle />
              {#if identity.isAuthenticated}
                <UserMenu />
              {/if}
            </div>
          </header>
        {/if}

        <div class={isFullHeight ? "flex-1 min-h-0 flex flex-col overflow-hidden" : ""}><Router base="#" /></div>
      </div>
    </div>
  {/if}
  <Toaster />
</Tooltip.Provider>
