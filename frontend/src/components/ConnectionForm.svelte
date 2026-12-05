<!--
  @component
  Create or edit a connection: name and type (fixed once created), sign-in
  method, the type's fields (secret ones as password inputs; left blank they
  keep their stored value), description, and who may use it. Edit mode also
  lists what uses the connection: workflow steps and what extensions report
  (e.g. MCP servers). For an OAuth2 sign-in in the
  browser it shows the redirect address to register with the provider. Escape
  cancels, Ctrl/Cmd+S or Ctrl/Cmd+Enter saves.
-->
<script lang="ts">
import { untrack } from "svelte";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { Card, CardContent, CardHeader } from "$lib/components/ui/card";
import {
  authModeDescription,
  authModeLabel,
  connectionFieldScope,
  connectionTypeDescription,
  connectionTypeLabel,
} from "$lib/connectionText";
import { t } from "$lib/i18n.svelte";
import {
  CONNECTION_NAME_PATTERN,
  type ConnectionInfo,
  type ConnectionTypeInfo,
  type ExtensionConnectionUsage,
  sensitiveFieldKeys,
} from "../../../shared/connections";
import StepConfigForm from "./StepConfigForm.svelte";

interface Props {
  /** The available connection types. */
  types: ConnectionTypeInfo[];
  /** The connection to edit, or null to create one. */
  connection: ConnectionInfo | null;
  /** Called with the saved connection. */
  onSaved: (connection: ConnectionInfo) => void;
  /** Called when the form is closed without saving. */
  onCancel: () => void;
}

let { types, connection, onSaved, onCancel }: Props = $props();

/** A workflow step that uses the connection. */
interface Usage {
  workflow: string;
  step: string;
}

let name = $state(untrack(() => connection?.name ?? ""));
let typeId = $state(untrack(() => connection?.type ?? types[0]?.type ?? ""));
let authMode = $state(untrack(() => connection?.authMode ?? ""));
let description = $state(untrack(() => connection?.description ?? ""));
let consumers = $state(untrack(() => connection?.consumers.join(", ") ?? ""));
/** Field values (plain and secret) as edited in the form. */
let values = $state<Record<string, unknown>>(untrack(() => ({ ...(connection?.config ?? {}) })));
let error = $state<string | null>(null);
let saving = $state(false);
let usages = $state<Usage[] | null>(null);
let extensionUsages = $state<ExtensionConnectionUsage[]>([]);
/** Redirect address of OAuth2 sign-ins in the browser, loaded when such a method is chosen. */
let redirectUri = $state<string | null>(null);

let type = $derived(types.find((candidate) => candidate.type === typeId));
let mode = $derived(type?.authModes.find((candidate) => candidate.id === authMode));

// Pick the first sign-in method when the type changes or none is chosen yet.
$effect(() => {
  if (type && !type.authModes.some((candidate) => candidate.id === authMode)) {
    authMode = type.authModes[0]?.id ?? "";
  }
});

/** The type's shared fields plus the selected sign-in method's fields, as one form schema. */
let schema = $derived.by(() => {
  const properties = {
    ...((type?.fields?.properties as Record<string, unknown> | undefined) ?? {}),
    ...((mode?.fields?.properties as Record<string, unknown> | undefined) ?? {}),
  };
  const required = [
    ...((type?.fields?.required as string[] | undefined) ?? []),
    ...((mode?.fields?.required as string[] | undefined) ?? []),
  ];
  return { type: "object", properties, required };
});

let secretKeys = $derived([...sensitiveFieldKeys(type?.fields), ...sensitiveFieldKeys(mode?.fields)]);
let storedSecrets = $derived(
  connection && connection.authMode === authMode ? secretKeys.filter((key) => connection.secretsSet.includes(key)) : [],
);

$effect(() => {
  const current = connection;
  if (!current) return;
  untrack(() => loadUsages(current.name));
});

$effect(() => {
  if (mode?.oauth?.grant !== "authorizationCode" || redirectUri !== null) return;
  untrack(() => loadRedirectUri());
});

/** Loads the redirect address of OAuth2 sign-ins in the browser. */
async function loadRedirectUri() {
  try {
    const res = await authFetch("/api/connection-oauth/config");
    if (res.ok) redirectUri = (await res.json()).redirectUri as string;
  } catch {
    redirectUri = null;
  }
}

/**
 * Loads what uses the connection: workflow steps and extension items.
 *
 * @param connectionName - The connection's name
 */
async function loadUsages(connectionName: string) {
  try {
    const res = await authFetch(`/api/connections/${encodeURIComponent(connectionName)}/usage`);
    if (res.ok) {
      const data = await res.json();
      usages = data.usages as Usage[];
      extensionUsages = (data.extensionUsages ?? []) as ExtensionConnectionUsage[];
    }
  } catch {
    usages = null;
  }
}

/** Saves the connection: plain fields as config, filled-in secret fields as secrets. */
async function save() {
  error = null;
  if (!connection && !new RegExp(CONNECTION_NAME_PATTERN).test(name)) {
    error = t("connections.nameFormat");
    return;
  }
  const keys = Object.keys(schema.properties);
  const config: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  for (const key of keys) {
    const value = values[key];
    if (secretKeys.includes(key)) {
      if (typeof value === "string" && value !== "") secrets[key] = value;
    } else if (value !== undefined && value !== "") {
      config[key] = value;
    }
  }
  const body = {
    type: typeId,
    authMode,
    description: description.trim() || null,
    config,
    secrets,
    consumers: consumers
      .split(",")
      .map((pattern) => pattern.trim())
      .filter((pattern) => pattern !== ""),
  };

  saving = true;
  try {
    const res = connection
      ? await authFetch(`/api/connections/${encodeURIComponent(connection.name)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        })
      : await authFetch("/api/connections", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, ...body }),
        });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      error = data.error ?? `HTTP ${res.status}`;
      return;
    }
    onSaved(data as ConnectionInfo);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    saving = false;
  }
}
/**
 * Keyboard handling as in the other forms: Escape cancels, Ctrl/Cmd+S or
 * Ctrl/Cmd+Enter saves.
 *
 * @param event - The keyboard event
 */
function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    onCancel();
  } else if ((event.key === "s" || event.key === "Enter") && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (!saving && type) save();
  }
}
</script>

<svelte:window onkeydown={handleKeydown} />

<Card class="bg-accent">
  <CardHeader class="pb-2">
    <span class="text-sm font-medium">
      {connection ? t("connections.editTitle", { name: connection.name }) : t("connections.addTitle")}
    </span>
  </CardHeader>
  <CardContent class="space-y-3">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="space-y-1">
        <label for="connection-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
        <input
          autocomplete="off"
          id="connection-name"
          type="text"
          bind:value={name}
          placeholder="github-api"
          disabled={connection !== null}
          class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm disabled:opacity-60"
        >
      </div>
      <div class="space-y-1">
        <label for="connection-type" class="text-xs font-medium text-muted-foreground">{t("connections.type")}</label>
        <select
          id="connection-type"
          bind:value={typeId}
          disabled={connection !== null}
          class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm disabled:opacity-60"
        >
          {#each types as candidate (candidate.type)}
            <option value={candidate.type}>{connectionTypeLabel(candidate)}</option>
          {/each}
          {#if connection && !type}
            <option value={connection.type}>{connection.type}</option>
          {/if}
        </select>
      </div>
    </div>

    {#if type}
      {#if connectionTypeDescription(type)}
        <p class="text-xs text-muted-foreground">{connectionTypeDescription(type)}</p>
      {/if}

      <div class="space-y-1">
        <label for="connection-auth" class="text-xs font-medium text-muted-foreground"
          >{t("connections.authMode")}</label
        >
        <select
          id="connection-auth"
          bind:value={authMode}
          class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
        >
          {#each type.authModes as candidate (candidate.id)}
            <option value={candidate.id}>{authModeLabel(type, candidate)}</option>
          {/each}
        </select>
        {#if mode && authModeDescription(type, mode)}
          <p class="text-xs text-muted-foreground">{authModeDescription(type, mode)}</p>
        {/if}
      </div>

      {#if Object.keys(schema.properties).length > 0}
        {#key `${typeId}:${authMode}`}
          <StepConfigForm
            {schema}
            {values}
            onchange={(next) => (values = next)}
            idPrefix="connection-field-"
            i18nScope={connectionFieldScope(type)}
          />
        {/key}
      {/if}
      {#if mode?.oauth?.grant === "authorizationCode" && redirectUri}
        <p class="text-xs text-muted-foreground">
          {t("connections.redirectUriHint")}
          <code class="select-all break-all rounded bg-background px-1">{redirectUri}</code>
        </p>
      {/if}
      {#if mode?.oauth && mode.oauth.grant !== "clientCredentials" && !connection?.oauth?.signedIn}
        <p class="text-xs text-muted-foreground">{t("connections.signInAfterSave")}</p>
      {/if}
      {#if storedSecrets.length > 0}
        <p class="text-xs text-muted-foreground">{t("connections.secretsKept", { keys: storedSecrets.join(", ") })}</p>
      {/if}
    {:else if connection}
      <p class="text-sm text-destructive">{t("connections.typeUnavailable", { type: connection.type })}</p>
    {/if}

    <div class="space-y-1">
      <label for="connection-description" class="text-xs font-medium text-muted-foreground">
        {t("connections.description")}
      </label>
      <input
        autocomplete="off"
        id="connection-description"
        type="text"
        bind:value={description}
        class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
      >
    </div>

    <div class="space-y-1">
      <label for="connection-consumers" class="text-xs font-medium text-muted-foreground">
        {t("connections.consumers")}
      </label>
      <input
        autocomplete="off"
        id="connection-consumers"
        type="text"
        bind:value={consumers}
        placeholder="workflow:daily-report, workflow:*"
        class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
      >
      <p class="text-xs text-muted-foreground">{t("connections.consumersHint")}</p>
    </div>

    {#if connection}
      <div class="space-y-1">
        <span class="text-xs font-medium text-muted-foreground">{t("connections.usedBy")}</span>
        {#if usages === null}
          <p class="text-xs text-muted-foreground">…</p>
        {:else if usages.length === 0 && extensionUsages.length === 0}
          <p class="text-xs text-muted-foreground">{t("connections.notUsed")}</p>
        {:else}
          <ul class="text-xs space-y-0.5">
            {#each usages as usage (`${usage.workflow}/${usage.step}`)}
              <li>
                <a class="underline" href="#/workflows/{encodeURIComponent(usage.workflow)}">{usage.workflow}</a>
                <span class="text-muted-foreground">({usage.step})</span>
              </li>
            {/each}
            {#each extensionUsages as usage (`${usage.extension}/${usage.label}`)}
              <li>
                {#if usage.route}
                  <a class="underline" href="#{usage.route}">{usage.label}</a>
                {:else}
                  {usage.label}
                {/if}
                <span class="text-muted-foreground">({usage.extension})</span>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}

    {#if error}
      <p class="text-sm font-bold text-destructive">{error}</p>
    {/if}
    <hr>
    <div class="flex gap-2">
      <Button size="sm" disabled={saving || !type} onclick={save}>
        {saving ? t("common.saving") : connection ? t("common.save") : t("common.add")}
      </Button>
      <Button size="sm" variant="outline" onclick={onCancel}>{t("common.cancel")}</Button>
    </div>
  </CardContent>
</Card>
