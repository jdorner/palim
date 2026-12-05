<script lang="ts">
import ArrowsClockwiseIcon from "phosphor-svelte/lib/ArrowsClockwiseIcon";
import ClipboardTextIcon from "phosphor-svelte/lib/ClipboardTextIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import NotificationBanner from "$lib/components/NotificationBanner.svelte";
import ToggleSwitch from "$lib/components/ToggleSwitch.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Card, CardContent, CardHeader } from "$lib/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { t } from "$lib/i18n.svelte";
import { formatTimestamp } from "$lib/utils";
import ConnectionSelect from "../components/ConnectionSelect.svelte";
import DeleteButton from "../components/DeleteButton.svelte";
import IconAction from "../components/IconAction.svelte";

interface McpServer {
  name: string;
  type: string;
  enabled: boolean;
  toolsHash: string | null;
  lastSyncedAt: number | null;
  lastError: string | null;
}

/**
 * Display label for an MCP transport type, falling back to the raw value.
 * @param type - Transport type (`stdio`, `streamable-http`, `sse`)
 * @returns The label
 */
function mcpTypeLabel(type: string): string {
  return t(`mcp.types.${type}` as "mcp.types.stdio", { default: type });
}

let servers = $state<McpServer[]>([]);
let sortedServers = $derived([...servers].sort((a, b) => a.name.localeCompare(b.name)));
let loading = $state(true);
let error = $state<string | null>(null);
let syncing = $state<string | null>(null);
let notificationMessage = $state<string | null>(null);

type TransportType = "stdio" | "streamable-http" | "sse";

/** Capability a connection needs to give an HTTP or SSE server its address and sign-in. */
const HTTP_CAPABILITY = "http";

/** Names of the connections an HTTP or SSE server can use. */
let httpConnections = $state<string[]>([]);

// Create/edit form state
let formMode = $state<"create" | "edit" | null>(null);
let editingName = $state<string | null>(null);
// Original config of the server being edited, so fields the form doesn't expose (env, cwd) survive a save
let editingConfig = $state<Record<string, unknown> | null>(null);
let formName = $state("");
let formType = $state<TransportType>("stdio");
let formCommand = $state("");
let formArgs = $state("");
let formUrl = $state("");
let formHeaders = $state("");
let formConnection = $state("");
let formError = $state<string | null>(null);
let submitting = $state(false);

// Delete confirmation state

// Import form state
let showImportForm = $state(false);
let importJson = $state("");
let importError = $state<string | null>(null);

async function loadServers() {
  try {
    const resp = await authFetch(`/ext/mcp/servers`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    servers = data.servers;
    error = null;
  } catch (err) {
    error = err instanceof Error ? err.message : t("mcp.loadFailed");
  } finally {
    loading = false;
  }
}

/** Loads the connections with HTTP access, for the connection dropdown. */
async function loadConnections() {
  try {
    const resp = await authFetch("/api/connections");
    if (!resp.ok) return;
    const data = (await resp.json()) as { connections: Array<{ name: string; capabilities: string[] }> };
    httpConnections = data.connections.filter((c) => c.capabilities.includes(HTTP_CAPABILITY)).map((c) => c.name);
  } catch {
    // Without the list the dropdown offers no connections; URL and headers still work.
  }
}

async function syncServer(name: string) {
  syncing = name;
  notificationMessage = null;
  try {
    const resp = await authFetch(`/ext/mcp/servers/${name}/sync`, { method: "POST" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    notificationMessage = data.changed ? t("mcp.skillRegenerated", { name }) : t("mcp.noChanges", { name });
    await loadServers();
  } catch (err) {
    notificationMessage = t("mcp.syncFailed", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    syncing = null;
  }
}

/** Reloads the list after a deletion (the DELETE itself is sent by DeleteButton). */
async function handleDeleted(name: string) {
  if (editingName === name) resetForm();
  await loadServers();
}

async function toggleEnabled(server: McpServer) {
  try {
    const resp = await authFetch(`/ext/mcp/servers/${server.name}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !server.enabled }),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    await loadServers();
  } catch (err) {
    error = t("mcp.toggleFailed", { error: err instanceof Error ? err.message : String(err) });
  }
}

function openCreateForm() {
  resetForm();
  showImportForm = false;
  formMode = "create";
}

async function openEditForm(server: McpServer) {
  showImportForm = false;
  formError = null;
  try {
    const resp = await authFetch(`/ext/mcp/servers/${server.name}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as { type: TransportType; config: Record<string, unknown> };
    const config = data.config ?? {};
    formMode = "edit";
    editingName = server.name;
    editingConfig = config;
    formName = server.name;
    formType = data.type;
    formCommand = typeof config.command === "string" ? config.command : "";
    formArgs = Array.isArray(config.args) ? config.args.join(", ") : "";
    formUrl = typeof config.url === "string" ? config.url : "";
    formConnection = typeof config.connection === "string" ? config.connection : "";
    formHeaders =
      config.headers && typeof config.headers === "object"
        ? Object.entries(config.headers as Record<string, string>)
            .map(([key, value]) => `${key}: ${value}`)
            .join("\n")
        : "";
  } catch (err) {
    error = t("mcp.loadConfigFailed", { error: err instanceof Error ? err.message : String(err) });
  }
}

function buildConfig(): Record<string, unknown> {
  // Keep stdio-only extras (env, cwd) when editing a server that stays stdio
  const preserved =
    formMode === "edit" && formType === "stdio" && editingConfig && "command" in editingConfig
      ? Object.fromEntries(Object.entries(editingConfig).filter(([key]) => key === "env" || key === "cwd"))
      : {};

  if (formType === "stdio") {
    const args = formArgs.trim() ? formArgs.split(",").map((a) => a.trim()) : [];
    return { ...preserved, command: formCommand, args };
  }

  const headers: Record<string, string> = {};
  if (formHeaders.trim()) {
    for (const line of formHeaders.split("\n")) {
      const idx = line.indexOf(":");
      if (idx > 0) headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
    }
  }
  return formConnection ? { url: formUrl, headers, connection: formConnection } : { url: formUrl, headers };
}

async function submitForm() {
  formError = null;
  const config = buildConfig();

  submitting = true;
  try {
    const resp =
      formMode === "create"
        ? await authFetch(`/ext/mcp/servers`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: formName, type: formType, config }),
          })
        : await authFetch(`/ext/mcp/servers/${editingName}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ type: formType, config }),
          });
    if (!resp.ok) {
      const data = await resp.json();
      formError = data.error || `HTTP ${resp.status}`;
      return;
    }
    resetForm();
    await loadServers();
  } catch (err) {
    formError = err instanceof Error ? err.message : t("chat.requestFailed");
  } finally {
    submitting = false;
  }
}

function resetForm() {
  formMode = null;
  editingName = null;
  editingConfig = null;
  formName = "";
  formType = "stdio";
  formCommand = "";
  formArgs = "";
  formUrl = "";
  formHeaders = "";
  formConnection = "";
  formError = null;
}

async function importServers() {
  importError = null;
  notificationMessage = null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(importJson);
  } catch {
    importError = t("mcp.invalidJson");
    return;
  }

  try {
    const resp = await authFetch(`/ext/mcp/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed),
    });
    if (!resp.ok) {
      const data = await resp.json();
      importError = data.error || `HTTP ${resp.status}`;
      return;
    }
    const data = await resp.json();
    const results = data.results as Array<{ name: string; status: string; reason?: string }>;
    const created = results.filter((r) => r.status === "created");
    const skipped = results.filter((r) => r.status === "skipped");
    const errors = results.filter((r) => r.status === "error");

    const parts: string[] = [];
    if (created.length) parts.push(`${created.length} added`);
    if (skipped.length) parts.push(`${skipped.length} skipped (already exist)`);
    if (errors.length) {
      const reasons = errors.map((r) => `${r.name}: ${r.reason ?? "unknown error"}`);
      parts.push(`${errors.length} failed: ${reasons.join("; ")}`);
    }
    notificationMessage = parts.join(", ");

    if (created.length > 0) {
      showImportForm = false;
      importJson = "";
      await loadServers();
    }
  } catch (err) {
    importError = err instanceof Error ? err.message : t("mcp.importFailed");
  }
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    if (formMode) {
      resetForm();
    } else if (showImportForm) {
      showImportForm = false;
      importError = null;
    }
  }
  if ((event.key === "s" || event.key === "Enter") && (event.ctrlKey || event.metaKey)) {
    if (formMode) {
      event.preventDefault();
      submitForm();
    } else if (showImportForm) {
      event.preventDefault();
      importServers();
    }
  }
}

$effect(() => {
  loadServers();
  loadConnections();
});
</script>

<!-- Row actions: Sync, Edit, Delete rightmost -->
{#snippet actions(server: McpServer)}
  <IconAction
    label={t("mcp.sync")}
    icon={ArrowsClockwiseIcon}
    iconClass={syncing === server.name ? "animate-spin" : ""}
    disabled={syncing === server.name}
    onclick={() => syncServer(server.name)}
  />
  <IconAction label={t("common.edit")} icon={PencilSimpleIcon} onclick={() => openEditForm(server)} />
  <DeleteButton
    url="/ext/mcp/servers/{server.name}"
    confirmTitle={t("mcp.deleteTitle")}
    confirmMessage={t("mcp.deleteConfirm", { name: server.name })}
    iconOnly
    onDeleted={() => handleDeleted(server.name)}
  />
{/snippet}

{#snippet serverForm()}
  <Card class="bg-accent">
    <CardHeader class="pb-2">
      <span class="text-sm font-medium">
        {formMode === "create" ? t("mcp.addTitle") : t("globalSecrets.editTitle", { key: editingName })}
      </span>
    </CardHeader>
    <CardContent class="space-y-3">
      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1">
          <label for="mcp-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
          <input
            autocomplete="off"
            id="mcp-name"
            type="text"
            bind:value={formName}
            placeholder="my-server"
            disabled={formMode === "edit"}
            class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm disabled:opacity-60"
          >
        </div>
        <div class="space-y-1">
          <label for="mcp-type" class="text-xs font-medium text-muted-foreground">{t("mcp.type")}</label>
          <select
            id="mcp-type"
            bind:value={formType}
            class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
          >
            <option value="stdio">{mcpTypeLabel("stdio")}</option>
            <option value="streamable-http">{mcpTypeLabel("streamable-http")}</option>
            <option value="sse">{mcpTypeLabel("sse")}</option>
          </select>
        </div>
      </div>

      {#if formType === "stdio"}
        <div class="space-y-1">
          <label for="mcp-command" class="text-xs font-medium text-muted-foreground">{t("mcp.command")}</label>
          <input
            autocomplete="off"
            id="mcp-command"
            type="text"
            bind:value={formCommand}
            placeholder="/usr/local/bin/mcp-server-postgres"
            class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
          >
        </div>
        <div class="space-y-1">
          <label for="mcp-args" class="text-xs font-medium text-muted-foreground">{t("mcp.arguments")}</label>
          <input
            autocomplete="off"
            id="mcp-args"
            type="text"
            bind:value={formArgs}
            placeholder="--connection-string=postgres://..."
            class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
          >
        </div>
      {:else}
        <div class="space-y-1">
          <label for="mcp-connection" class="text-xs font-medium text-muted-foreground">{t("mcp.connection")}</label>
          <ConnectionSelect
            id="mcp-connection"
            value={formConnection}
            items={httpConnections}
            capabilities={[HTTP_CAPABILITY]}
            class="px-3 py-1.5 text-sm"
            onchange={(value) => (formConnection = value)}
          />
          <p class="text-xs text-muted-foreground">{t("mcp.connectionHint")}</p>
        </div>
        <div class="space-y-1">
          <label for="mcp-url" class="text-xs font-medium text-muted-foreground">
            {formConnection ? t("mcp.path") : t("mcp.url")}
          </label>
          <input
            autocomplete="off"
            id="mcp-url"
            type="text"
            bind:value={formUrl}
            placeholder={formConnection ? "" : "https://api.example.com/mcp"}
            class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
          >
          {#if formConnection}
            <p class="text-xs text-muted-foreground">{t("mcp.pathHint")}</p>
          {/if}
        </div>
        <div class="space-y-1">
          <label for="mcp-headers" class="text-xs font-medium text-muted-foreground">{t("mcp.headers")}</label>
          <textarea
            id="mcp-headers"
            bind:value={formHeaders}
            placeholder={t("mcp.headersPlaceholder")}
            rows="2"
            class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
          ></textarea>
          {#if formMode === "edit"}
            <p class="text-xs text-muted-foreground">{t("mcp.headersRedactedHint")}</p>
          {/if}
        </div>
      {/if}

      {#if formError}
        <p class="text-sm font-bold text-destructive">{formError}</p>
      {/if}
      <hr>
      <div class="flex gap-2">
        <Button size="sm" disabled={submitting} onclick={submitForm}>
          {submitting ? t("common.saving") : formMode === "create" ? t("common.add") : t("common.save")}
        </Button>
        <Button size="sm" variant="outline" onclick={resetForm}>{t("common.cancel")}</Button>
      </div>
    </CardContent>
  </Card>
{/snippet}

<svelte:window onkeydown={handleKeydown} />

<div class="space-y-4">
  <div class="flex items-center gap-2">
    <Button size="sm" onclick={() => (formMode ? resetForm() : openCreateForm())}>
      {#if !formMode}
        <PlusIcon size={14} class="mr-1.5" aria-hidden="true" />
      {/if}
      {formMode ? t("common.cancel") : t("mcp.addServer")}
    </Button>
    <Button
      size="sm"
      onclick={() => {
        showImportForm = !showImportForm;
        resetForm();
      }}
    >
      <ClipboardTextIcon size={14} class="mr-1.5" aria-hidden="true" />
      {t("mcp.import")}
    </Button>
  </div>

  <NotificationBanner message={notificationMessage} />

  {#if error}
    <div class="error-card">
      <p class="error-card-message">{error}</p>
    </div>
  {/if}

  {#if showImportForm}
    <Card class="bg-accent">
      <CardHeader class="pb-2">
        <span class="text-sm font-medium">{t("mcp.importTitle")}</span>
      </CardHeader>
      <CardContent class="space-y-3">
        <p class="text-xs text-muted-foreground">
          {t("mcp.importHint")}
        </p>
        <textarea
          bind:value={importJson}
          placeholder={'{\n  "mcpServers": {\n    "server-name": {\n      "command": "npx",\n      "args": ["-y", "@some/mcp-server"]\n    }\n  }\n}'}
          rows="8"
          class="block w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
        ></textarea>

        {#if importError}
          <p class="text-sm font-bold text-destructive">{importError}</p>
        {/if}

        <div class="flex gap-2">
          <Button size="sm" onclick={importServers}>{t("mcp.import")}</Button>
          <Button
            size="sm"
            variant="outline"
            onclick={() => {
              showImportForm = false;
              importError = null;
              notificationMessage = null;
            }}
            >{t("common.cancel")}</Button
          >
        </div>
      </CardContent>
    </Card>
  {/if}

  {#if formMode === "create"}
    {@render serverForm()}
  {/if}

  {#if loading}
    <LoadingIndicator />
  {:else if servers.length === 0 && !formMode && !showImportForm}
    <p class="text-sm text-muted-foreground">
      {t("mcp.empty")}
    </p>
  {:else}
    {#if editingName}
      {@render serverForm()}
    {/if}

    <!-- Mobile & Tablet: Card layout -->
    <div class="responsive-cards">
      {#each sortedServers as server (server.name)}
        <div class="rounded-md border border-border p-4 space-y-3 {editingName === server.name ? "bg-accent" : ""}">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="font-medium block">{server.name}</span>
              {#if server.lastError}
                <p class="text-xs text-destructive mt-0.5 line-clamp-2">{server.lastError}</p>
              {/if}
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <Badge variant="outline">{mcpTypeLabel(server.type)}</Badge>
              <ToggleSwitch
                checked={server.enabled}
                onChange={() => toggleEnabled(server)}
                aria-label={server.enabled ? t("mcp.disable") : t("mcp.enable")}
              />
            </div>
          </div>

          <div class="text-sm text-muted-foreground">
            {t("mcp.lastSynced", { time: formatTimestamp(server.lastSyncedAt) })}
          </div>

          <hr>

          <div class="flex flex-wrap items-center gap-2">
            {@render actions(server)}
          </div>
        </div>
      {/each}
    </div>

    <!-- Desktop: Table layout -->
    <div class="responsive-table rounded-md border border-border">
      <Table>
        <TableHeader class="bg-muted/30">
          <TableRow>
            <TableHead>{t("common.name")}</TableHead>
            <TableHead>{t("mcp.type")}</TableHead>
            <TableHead>{t("mcp.colLastSynced")}</TableHead>
            <TableHead class="text-center">{t("webhooks.enabled")}</TableHead>
            <TableHead class="text-center">{t("common.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each sortedServers as server (server.name)}
            <TableRow class={editingName === server.name ? "bg-accent" : ""}>
              <TableCell>
                <span class="font-medium">{server.name}</span>
                {#if server.lastError}
                  <p class="text-xs text-destructive mt-0.5">{server.lastError}</p>
                {/if}
              </TableCell>
              <TableCell>
                <Badge variant="outline">{mcpTypeLabel(server.type)}</Badge>
              </TableCell>
              <TableCell class="text-sm text-muted-foreground">
                {formatTimestamp(server.lastSyncedAt)}
              </TableCell>
              <TableCell class="text-center">
                <ToggleSwitch
                  checked={server.enabled}
                  onChange={() => toggleEnabled(server)}
                  aria-label={server.enabled ? t("mcp.disable") : t("mcp.enable")}
                />
              </TableCell>
              <TableCell class="text-right w-1">
                <div class="inline-flex items-center justify-end gap-1 flex-nowrap">
                  {@render actions(server)}
                </div>
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</div>
