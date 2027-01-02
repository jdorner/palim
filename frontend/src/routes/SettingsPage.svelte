<script lang="ts">
import GearIcon from "phosphor-svelte/lib/GearIcon";
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import { untrack } from "svelte";
import { fly, slide } from "svelte/transition";
import { authFetch } from "$lib/auth";
import { modelStore } from "$lib/chat/modelStore.svelte";
import IconAction from "$lib/components/IconAction.svelte";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import ToggleSwitch from "$lib/components/ToggleSwitch.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "$lib/components/ui/tabs";
import { extensions as liveExtensions } from "$lib/extensions/extensionStore";
import { t, tx } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { settings } from "$lib/settingsStore.svelte";
import { toast } from "$lib/toast.svelte";
import { PersistedTab } from "$lib/ui/persistedTab.svelte";
import { PERMISSIONS } from "$shared/auth";
import type { ExtensionInfo } from "$shared/extensions";
import type { AvailableModel, ModelIntent } from "$shared/models";
import PermissionNotice from "../components/common/PermissionNotice.svelte";
import GlobalSecretForm from "../components/secrets/GlobalSecretForm.svelte";
import SecretForm from "../components/secrets/SecretForm.svelte";
import GlobalVariableForm from "../components/settings/GlobalVariableForm.svelte";
import IntentModelSelector from "../components/settings/IntentModelSelector.svelte";
import ModelSelector from "../components/settings/ModelSelector.svelte";
import SettingsForm from "../components/settings/SettingsForm.svelte";

const canSetModels = $derived(identity.can("update", "Model"));
const canManageExtensions = $derived(identity.can("manage", "Extension"));

let extensions = $state<ExtensionInfo[]>([]);
let loading = $state(true);
let error = $state<string | null>(null);

/** Available models for the intent selectors. */
let availableModels = $state<AvailableModel[]>([]);

/** Currently open settings panel (extension name) or null. */
let settingsOpen = $state<string | null>(null);

/** Fetched settings data for the open panel. */
let settingsData = $state<{ schema: Record<string, unknown>; values: Record<string, unknown> } | null>(null);

/** Whether settings are currently loading. */
let settingsLoading = $state(false);

/** Whether the secret vault is available. `null` = not yet checked, `true` = available, `false` = disabled. */
let vaultAvailable = $state<boolean | null>(null);

function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && settingsOpen) {
    settingsOpen = null;
    settingsData = null;
  }
}

$effect(() => {
  if (settingsOpen) {
    window.addEventListener("keydown", handleKeydown);
    return () => window.removeEventListener("keydown", handleKeydown);
  }
});

function toggleThinking() {
  settings.toggleThinkingExpanded();
  toast.success(settings.thinkingExpanded ? t("settings.thinkingExpanded") : t("settings.thinkingCollapsed"));
}

async function handleIntentChange(intent: ModelIntent, modelId: string | null) {
  let success: boolean;
  if (modelId) {
    success = await modelStore.setIntentModel(intent, modelId);
  } else {
    success = await modelStore.clearIntentModel(intent);
  }
  if (success) {
    toast.success(
      modelId ? t("settings.intentSet", { intent, model: modelId }) : t("settings.intentReset", { intent }),
    );
  } else {
    toast.error(t("settings.intentUpdateFailed", { intent }));
  }
}

/**
 * Current runtime warnings of an extension. Read from the app-wide extension
 * store, which refetches on `extension_schemas_changed`, so warnings stay live
 * while this page's own list is only loaded once.
 */
function warningsOf(ext: ExtensionInfo): string[] {
  return $liveExtensions.find((e) => e.name === ext.name)?.warnings ?? ext.warnings ?? [];
}

async function fetchExtensions() {
  loading = true;
  error = null;
  try {
    const res = await authFetch("/api/extensions");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    extensions = (await res.json()).sort((a: ExtensionInfo, b: ExtensionInfo) => a.name.localeCompare(b.name));
    // Check vault availability if any extension has secretsSchema
    const extWithSecrets = extensions.find((e) => e.secretsSchema);
    if (extWithSecrets) {
      checkVaultAvailability(extWithSecrets.name);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : t("common.unknownError");
  } finally {
    loading = false;
  }
}

/** Probes vault availability by attempting a secrets fetch for one extension. */
async function checkVaultAvailability(extName: string) {
  try {
    const res = await authFetch(`/api/extensions/${extName}/secrets`);
    vaultAvailable = res.status !== 503;
  } catch {
    vaultAvailable = false;
  }
}

async function toggleExtension(ext: ExtensionInfo) {
  const previous = ext.enabled;
  extensions = extensions.map((e) => (e.name === ext.name ? { ...e, enabled: !previous } : e));

  try {
    const res = await authFetch(`/api/extensions/${ext.name}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: !previous }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      throw new Error(body?.error ?? `HTTP ${res.status}`);
    }
    toast.success(t(!previous ? "settings.extensionEnabled" : "settings.extensionDisabled", { name: ext.name }));
  } catch (err) {
    extensions = extensions.map((e) => (e.name === ext.name ? { ...e, enabled: previous } : e));
    toast.error(err instanceof Error ? err.message : t("settings.toggleFailed"));
  }
}

function formatStats(ext: ExtensionInfo): string {
  const parts: string[] = [];
  if (ext.toolCount > 0) parts.push(t("settings.tools", { count: ext.toolCount }));
  if (ext.routeCount > 0) parts.push(t("settings.routes", { count: ext.routeCount }));
  if (ext.queueCount > 0) parts.push(t("settings.queues", { count: ext.queueCount }));
  if (ext.skillCount > 0) parts.push(t("settings.skills", { count: ext.skillCount }));
  return parts.length > 0 ? parts.join(", ") : "-";
}

async function openSettings(ext: ExtensionInfo) {
  if (settingsOpen === ext.name) {
    settingsOpen = null;
    settingsData = null;
    return;
  }
  settingsOpen = ext.name;
  settingsData = null;
  settingsLoading = true;
  try {
    if (ext.settingsSchema) {
      const res = await authFetch(`/api/extensions/${ext.name}/settings`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      settingsData = await res.json();
    }
  } catch {
    settingsData = null;
  } finally {
    settingsLoading = false;
  }
}

const SETTINGS_TABS = ["model", "extensions", "variables", "secrets"] as const;
const activeTab = new PersistedTab<(typeof SETTINGS_TABS)[number]>("settings-active-tab", "model", SETTINGS_TABS);

$effect(() => {
  untrack(() => {
    fetchExtensions();
  });
});
</script>

<Tabs
  value={activeTab.value}
  onValueChange={(tab) => activeTab.set(tab as (typeof SETTINGS_TABS)[number])}
  class="space-y-4"
>
  <TabsList>
    <TabsTrigger value="model">
      {t("settings.tabModels")}
    </TabsTrigger>
    <TabsTrigger value="extensions">
      {t("settings.tabExtensions")}
    </TabsTrigger>
    <TabsTrigger value="variables">
      {t("settings.tabVariables")}
    </TabsTrigger>
    <TabsTrigger value="secrets">
      {t("settings.tabSecrets")}
    </TabsTrigger>
  </TabsList>

  <TabsContent value="model" class="space-y-4">
    {#if canSetModels}
      <div class="info-banner">
        <InfoIcon class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.changesNextJob")}</span>
      </div>
    {:else}
      <PermissionNotice needs={[PERMISSIONS.MODELS_WRITE]} />
    {/if}
    <h3 class="text-sm font-semibold text-foreground">{t("settings.defaultModel")}</h3>
    <ModelSelector bind:availableModels disabled={!canSetModels} />
    <div class="flex items-center justify-between rounded-md border border-border px-3 py-2">
      <div>
        <p class="text-sm font-medium">{t("settings.expandThinking")}</p>
        <p class="text-xs text-muted-foreground">{t("settings.expandThinkingHint")}</p>
      </div>
      <ToggleSwitch
        checked={settings.thinkingExpanded}
        onChange={() => toggleThinking()}
        aria-label={t("settings.toggleThinking")}
      />
    </div>
    <div class="space-y-2">
      <h3 class="text-sm font-semibold text-foreground">{t("settings.intentModels")}</h3>
      <p class="text-xs text-muted-foreground">
        {t("settings.intentModelsHint")}
      </p>
      <IntentModelSelector
        intent="vision"
        label={t("settings.intentVision")}
        description={t("settings.intentVisionHint")}
        models={availableModels}
        selectedModelId={modelStore.intents.vision}
        defaultModelId={modelStore.selectedModelId}
        disabled={!canSetModels}
        onchange={handleIntentChange}
        reasoningIntent="vision"
      />
      <IntentModelSelector
        intent="embedding"
        label={t("settings.intentEmbedding")}
        description={t("settings.intentEmbeddingHint")}
        models={availableModels}
        selectedModelId={modelStore.intents.embedding}
        defaultModelId={modelStore.selectedModelId}
        disabled={!canSetModels}
        onchange={handleIntentChange}
      />
    </div>
  </TabsContent>

  <TabsContent value="extensions" class="space-y-3">
    {#if canManageExtensions}
      <div class="info-banner">
        <InfoIcon class="w-4 h-4 shrink-0" aria-hidden="true" />
        <span>{t("settings.disableWarning")}</span>
      </div>
    {:else}
      <PermissionNotice needs={[PERMISSIONS.EXTENSIONS_WRITE]} />
    {/if}

    {#if loading}
      <LoadingIndicator />
    {:else if error}
      <div class="error-card">
        <p class="error-card-message">{t("settings.loadExtensionsFailed")}</p>
        <p class="error-card-detail">{error}</p>
      </div>
    {:else if extensions.length === 0}
      <p class="text-sm text-muted-foreground">{t("settings.noExtensions")}</p>
    {:else}
      <div class="rounded-md border border-border">
        <Table>
          <TableHeader class="bg-muted/30">
            <TableRow>
              <TableHead class="w-4 text-center"></TableHead>
              <TableHead>{t("common.name")}</TableHead>
              <TableHead class="hidden w-20 sm:table-cell">{t("settings.colVersion")}</TableHead>
              <TableHead class="hidden w-20 sm:table-cell">{t("settings.colSource")}</TableHead>
              <TableHead class="hidden xl:table-cell lg:table-cell">{t("common.description")}</TableHead>
              <TableHead class="hidden xl:table-cell">{t("settings.colStats")}</TableHead>
              <TableHead class="w-16 text-right">{t("settings.colEnabled")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each extensions as ext (ext.name)}
              <TableRow>
                <TableCell>
                  {#if ext.settingsSchema || ext.secretsSchema}
                    <IconAction
                      size="xs"
                      icon={GearIcon}
                      label={t("settings.settingsFor", { name: ext.name })}
                      onclick={() => openSettings(ext)}
                    />
                  {/if}
                </TableCell>
                <TableCell class="font-medium">
                  <span class="inline-flex items-center gap-1.5">
                    {#if ext.settingsSchema || ext.secretsSchema}
                      <a
                        href="#settings-{ext.name}"
                        class="text-left"
                        onclick={(e) => {
                          e.preventDefault();
                          openSettings(ext);
                        }}
                      >
                        {ext.name}
                      </a>
                    {:else}
                      {ext.name}
                    {/if}
                    {#if ext.error}
                      <span title={ext.error} class="text-destructive cursor-help">
                        <WarningIcon class="w-4 h-4" aria-label={t("settings.initError", { error: ext.error })} />
                      </span>
                    {:else if warningsOf(ext).length > 0}
                      <span title={warningsOf(ext).join("\n")} class="warning-text cursor-help">
                        <WarningIcon
                          class="w-4 h-4"
                          aria-label={t("settings.extensionWarnings", { count: warningsOf(ext).length })}
                        />
                      </span>
                    {/if}
                    {#if ext.deprecated}
                      {const notice = $derived(
                        t("settings.deprecatedNotice", {
                          reason: tx(ext.name, "deprecated", ext.deprecated),
                        }),
                      )}
                      <Badge
                        variant="warning-outline"
                        class="px-1.5 py-0 cursor-help"
                        title={notice}
                        aria-label={notice}
                      >
                        {t("settings.deprecated")}
                      </Badge>
                    {/if}
                  </span>
                  <!-- Narrow screens: version and source move under the name instead of their own columns -->
                  <span class="block text-xs font-normal text-muted-foreground sm:hidden">
                    v{ext.version} · {t(`settings.source.${ext.source}`)}
                  </span>
                </TableCell>
                <TableCell class="hidden sm:table-cell">
                  <Badge variant="secondary" class="font-mono font-normal">v{ext.version}</Badge>
                </TableCell>
                <TableCell class="hidden sm:table-cell">
                  <Badge variant="outline">{t(`settings.source.${ext.source}`)}</Badge>
                </TableCell>
                <TableCell class="hidden lg:table-cell text-xs text-muted-foreground">
                  {ext.description ? tx(ext.name, "description", ext.description) : "-"}
                </TableCell>
                <TableCell class="text-muted-foreground hidden xl:table-cell"> {formatStats(ext)} </TableCell>
                <TableCell class="text-right">
                  {#if ext.core !== true}
                    <ToggleSwitch
                      checked={ext.enabled}
                      disabled={!canManageExtensions}
                      onChange={() => toggleExtension(ext)}
                      aria-label={ext.enabled
                        ? t("settings.disableExt", { name: ext.name })
                        : t("settings.enableExt", { name: ext.name })}
                    />
                  {/if}
                </TableCell>
              </TableRow>
              {#if settingsOpen === ext.name}
                <TableRow>
                  <TableCell colspan={7} class="p-0! bg-muted/30">
                    <div in:fly={{ y: -10, duration: 300 }} out:slide={{ duration: 200 }}>
                      <div class="p-4 space-y-6">
                        {#if ext.deprecated}
                          <div role="note" class="warning-box flex items-start gap-2 px-3 py-2 text-sm">
                            <WarningIcon class="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                            <p>
                              {t("settings.deprecatedNotice", { reason: tx(ext.name, "deprecated", ext.deprecated) })}
                            </p>
                          </div>
                        {/if}
                        {#if warningsOf(ext).length > 0}
                          <div role="alert" class="warning-box flex items-start gap-2 px-3 py-2 text-sm">
                            <WarningIcon class="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
                            <ul class="space-y-0.5">
                              {#each warningsOf(ext) as warning (warning)}
                                <li>{warning}</li>
                              {/each}
                            </ul>
                          </div>
                        {/if}
                        {#if settingsLoading}
                          <LoadingIndicator />
                        {:else if settingsData}
                          <SettingsForm
                            extensionName={ext.name}
                            schema={settingsData.schema}
                            initialValues={settingsData.values}
                            readonly={!canManageExtensions}
                          />
                        {:else if ext.settingsSchema}
                          <p class="text-sm text-muted-foreground">{t("settings.loadSettingsFailed")}</p>
                        {/if}

                        {#if ext.secretsSchema && vaultAvailable}
                          {#if settingsData || !ext.settingsSchema}
                            {#if ext.settingsSchema}
                              <hr class="border-border">
                              <h4 class="text-sm font-semibold text-foreground">{t("settings.secrets")}</h4>
                            {/if}
                            <SecretForm extensionName={ext.name} schema={ext.secretsSchema} />
                          {/if}
                        {/if}
                      </div>
                    </div>
                  </TableCell>
                </TableRow>
              {/if}
            {/each}
          </TableBody>
        </Table>
      </div>
    {/if}
  </TabsContent>

  <TabsContent value="variables" class="space-y-3">
    <GlobalVariableForm />
  </TabsContent>

  <TabsContent value="secrets" class="space-y-3">
    <GlobalSecretForm />
  </TabsContent>
</Tabs>
