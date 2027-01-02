<!--
  @component
  Create or edit a connection: name and type (fixed once created), sign-in
  method, the type's fields (secret ones as password inputs; left blank they
  keep their stored value), description, and who may use it. Parts a connection
  may leave out (`fieldGroups`, e.g. a mail account's outgoing server) are boxes
  the user adds and removes. Edit mode also
  lists what uses the connection: workflow steps and what extensions report
  (e.g. MCP servers). For an OAuth2 sign-in in the
  browser it shows the redirect address to register with the provider. Escape
  cancels, Ctrl/Cmd+S or Ctrl/Cmd+Enter saves. `inline` renders the same form
  without the dialog (a chat card), and `initial` prefills it from a proposal.
-->
<script lang="ts">
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { tick, untrack } from "svelte";
import { authFetch } from "$lib/auth";
import IconAction from "$lib/components/IconAction.svelte";
import InfoTip from "$lib/components/InfoTip.svelte";
import { Button } from "$lib/components/ui/button";
import { Dialog } from "$lib/components/ui/dialog";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import {
  authModeDescription,
  authModeLabel,
  connectionFieldScope,
  connectionFieldTitle,
  connectionTypeDescription,
  connectionTypeLabel,
  fieldGroupLabel,
} from "$lib/connections/connectionText";
import { i18n, t } from "$lib/i18n.svelte";
import { mergeConsumers } from "$lib/present/setupCards";
import {
  CONNECTION_NAME_PATTERN,
  type ConnectionFieldGroup,
  type ConnectionInfo,
  type ConnectionTypeInfo,
  type ExtensionConnectionUsage,
  hasFieldGroup,
  sensitiveFieldKeys,
} from "$shared/connections";
import CopyAction from "../common/CopyAction.svelte";
import StepConfigForm from "../forms/StepConfigForm.svelte";
import ConsumerPatternInput from "./ConsumerPatternInput.svelte";

interface Props {
  /** The available connection types. */
  types: ConnectionTypeInfo[];
  /** The connection to edit, or null to create one. */
  connection: ConnectionInfo | null;
  /** Called with the saved connection. */
  onSaved: (connection: ConnectionInfo) => void;
  /** Called when the form is closed without saving. Inline forms without it show no cancel button. */
  onCancel?: () => void;
  /**
   * Prefill from a proposal. For a new connection it sets every field; for an
   * existing one only its consumers are added to the stored ones.
   */
  initial?: ConnectionProposalInit;
  /** Keeps the name of a new connection fixed (the chat card's ref). */
  nameLocked?: boolean;
  /** Renders the form in place instead of in a dialog. */
  inline?: boolean;
  /** Shows the connection without letting the user change it. */
  readonly?: boolean;
}

/** Prefill of the form from a proposal (never secret values). */
export interface ConnectionProposalInit {
  name?: string;
  type?: string;
  authMode?: string;
  description?: string;
  config?: Record<string, unknown>;
  consumers?: string[];
}

let {
  types,
  connection,
  onSaved,
  onCancel,
  initial,
  nameLocked = false,
  inline = false,
  readonly = false,
}: Props = $props();

/** Prefix of element IDs, unique per form (several cards can be on one page). */
const uid = $props.id();

/** A workflow step that uses the connection. */
interface Usage {
  workflow: string;
  step: string;
}

let name = $state(untrack(() => connection?.name ?? initial?.name ?? ""));
let typeId = $state(untrack(() => connection?.type ?? initial?.type ?? types[0]?.type ?? ""));
let authMode = $state(untrack(() => connection?.authMode ?? initial?.authMode ?? ""));
let description = $state(untrack(() => connection?.description ?? initial?.description ?? ""));
let consumers = $state<string[]>(
  untrack(() =>
    connection ? mergeConsumers(connection.consumers, initial?.consumers ?? []) : [...(initial?.consumers ?? [])],
  ),
);
/** Field values (plain and secret) as edited in the form; a proposal never carries secret ones. */
let values = $state<Record<string, unknown>>(untrack(() => ({ ...(connection?.config ?? initial?.config ?? {}) })));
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

/** Settings the form was opened with; they decide which optional parts are open at first. */
const initialConfig = untrack(() => connection?.config ?? initial?.config ?? {});
/** Optional parts the user added (true) or removed (false), keyed by type and group. */
let groupChoices = $state<Record<string, boolean>>({});

/**
 * Whether the connection has an optional part.
 *
 * @param group - The field group
 * @returns True when its fields are shown and saved
 */
function groupOpen(group: ConnectionFieldGroup): boolean {
  return groupChoices[`${typeId}/${group.id}`] ?? hasFieldGroup(group, initialConfig);
}

/**
 * The fields in display order: the type's, then the sign-in method's. In a type
 * with groups the sign-in method's come before the first group, so a mail
 * account's password follows its user name.
 */
let fieldOrder = $derived.by(() => {
  const own = Object.keys((type?.fields?.properties as Record<string, unknown> | undefined) ?? {});
  const signIn = Object.keys(schema.properties).filter((key) => !own.includes(key));
  const firstGroup = own.findIndex((key) => type?.fieldGroups?.some((group) => group.fields.includes(key)));
  return firstGroup < 0 ? [...own, ...signIn] : own.toSpliced(firstGroup, 0, ...signIn);
});

/** The ordered fields as sections: runs of plain fields, and each group at the place of its first field. */
let sections = $derived.by(() => {
  const result: { id: string; group?: ConnectionFieldGroup; keys: string[] }[] = [];
  for (const key of fieldOrder) {
    const group = type?.fieldGroups?.find((candidate) => candidate.fields.includes(key));
    const last = result.at(-1);
    if (group) {
      const own = result.find((section) => section.group?.id === group.id);
      if (own) own.keys.push(key);
      else result.push({ id: `group:${group.id}`, group, keys: [key] });
    } else if (last && !last.group) last.keys.push(key);
    else result.push({ id: `fields:${key}`, keys: [key] });
  }
  return result;
});

/** The parts the connection lacks; their "Add" buttons share one row after the last group. */
let closedGroups = $derived((type?.fieldGroups ?? []).filter((group) => !groupOpen(group)));
let lastGroupSection = $derived(sections.findLast((section) => section.group)?.id);

/**
 * The form schema of some of the fields.
 *
 * @param keys - The fields
 * @returns The part of the schema with these fields
 */
function partOf(keys: string[]): Record<string, unknown> {
  const properties = schema.properties as Record<string, unknown>;
  return {
    type: "object",
    properties: Object.fromEntries(keys.map((key) => [key, properties[key]])),
    required: schema.required.filter((key) => keys.includes(key)),
  };
}

/**
 * Takes over the values of one section; a field it no longer has was cleared.
 *
 * @param keys - The section's fields
 * @param next - Their new values
 */
function updateSection(keys: string[], next: Record<string, unknown>) {
  values = { ...Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key))), ...next };
}

/**
 * Adds or removes an optional part and moves the focus along, as the clicked
 * button disappears. Removing it clears its fields.
 *
 * @param group - The field group
 * @param open - Whether the connection has it
 */
async function setGroup(group: ConnectionFieldGroup, open: boolean) {
  groupChoices = { ...groupChoices, [`${typeId}/${group.id}`]: open };
  if (!open) updateSection(group.fields, {});
  error = null;
  await tick();
  document.getElementById(open ? `${uid}-field-${group.key}` : `${uid}-add-${group.id}`)?.focus();
}

let secretKeys = $derived([...sensitiveFieldKeys(type?.fields), ...sensitiveFieldKeys(mode?.fields)]);
let storedSecrets = $derived(
  connection && connection.authMode === authMode ? secretKeys.filter((key) => connection.secretsSet.includes(key)) : [],
);

/** Tells at each stored secret field that leaving it empty keeps the value. */
let secretHints = $derived(
  readonly ? {} : Object.fromEntries(storedSecrets.map((key) => [key, t("connections.secretKept")])),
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
  const groups = type?.fieldGroups ?? [];
  const openGroups = groups.filter(groupOpen);
  if (type && groups.length > 0 && openGroups.length === 0) {
    error = t("connections.groupNeeded", {
      groups: i18n.format.list(
        groups.map((group) => fieldGroupLabel(type, group)),
        { type: "disjunction" },
      ),
    });
    return;
  }
  const incomplete = openGroups.find((group) => !hasFieldGroup(group, values));
  if (type && incomplete) {
    error = t("connections.groupIncomplete", {
      group: fieldGroupLabel(type, incomplete),
      field: connectionFieldTitle(type, incomplete.key),
    });
    return;
  }
  const left = groups.filter((group) => !openGroups.includes(group)).flatMap((group) => group.fields);
  const keys = Object.keys(schema.properties).filter((key) => !left.includes(key));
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
    consumers,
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
/** Ctrl/Cmd+S in the dialog: save unless a save is running or no type is chosen. */
function saveShortcut() {
  if (!readonly && !saving && type) save();
}
</script>

{#snippet sectionFields(type: ConnectionTypeInfo, keys: string[])}
  <StepConfigForm
    schema={partOf(keys)}
    {values}
    {readonly}
    onchange={(next) => updateSection(keys, next)}
    fieldHints={secretHints}
    idPrefix="{uid}-field-"
    i18nScope={connectionFieldScope(type)}
  />
{/snippet}

{#snippet fields()}
  <div class="space-y-3">
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div class="space-y-1">
        <label for="{uid}-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
        <Input
          autocomplete="off"
          id="{uid}-name"
          type="text"
          bind:value={name}
          placeholder="github-api"
          disabled={connection !== null}
        />
      </div>
      <div class="space-y-1">
        <label for="{uid}-type" class="text-xs font-medium text-muted-foreground">{t("connections.type")}</label>
        <NativeSelect id="{uid}-type" bind:value={typeId} disabled={connection !== null}>
          {#each types as candidate (candidate.type)}
            <option value={candidate.type}>{connectionTypeLabel(candidate)}</option>
          {/each}
          {#if connection && !type}
            <option value={connection.type}>{connection.type}</option>
          {/if}
        </NativeSelect>
      </div>
    </div>

    {#if type}
      {#if connectionTypeDescription(type)}
        <p class="text-xs text-muted-foreground">{connectionTypeDescription(type)}</p>
      {/if}

      <div class="space-y-1">
        <span class="inline-flex items-center gap-1">
          <label for="{uid}-auth" class="text-xs font-medium text-muted-foreground">{t("connections.authMode")}</label>
          {#if mode && authModeDescription(type, mode)}
            <InfoTip text={authModeDescription(type, mode)} />
          {/if}
        </span>
        <NativeSelect id="{uid}-auth" bind:value={authMode} disabled={readonly}>
          {#each type.authModes as candidate (candidate.id)}
            <option value={candidate.id}>{authModeLabel(type, candidate)}</option>
          {/each}
        </NativeSelect>
      </div>

      {#key `${typeId}:${authMode}`}
        {#each sections as section (section.id)}
          {const group = section.group}
          {#if !group}
            {@render sectionFields(type, section.keys)}
          {:else if groupOpen(group)}
            <fieldset
              class="min-w-0 space-y-3 rounded-md border border-border p-3"
              aria-labelledby="{uid}-group-{group.id}"
            >
              <div class="flex min-h-6 items-center justify-between gap-2">
                <span id="{uid}-group-{group.id}" class="text-sm font-medium">{fieldGroupLabel(type, group)}</span>
                {#if !readonly}
                  <IconAction
                    label={t("connections.removeGroup", { group: fieldGroupLabel(type, group) })}
                    icon={TrashIcon}
                    tone="destructive"
                    size="xs"
                    onclick={() => setGroup(group, false)}
                  />
                {/if}
              </div>
              {@render sectionFields(type, section.keys)}
            </fieldset>
          {/if}
          {#if !readonly && section.id === lastGroupSection && closedGroups.length > 0}
            <div class="flex flex-wrap gap-2">
              {#each closedGroups as closed (closed.id)}
                <Button
                  id="{uid}-add-{closed.id}"
                  type="button"
                  size="xs"
                  variant="outline"
                  onclick={() => setGroup(closed, true)}
                >
                  <PlusIcon size={14} class="mr-1" aria-hidden="true" />
                  {t("connections.addGroup", { group: fieldGroupLabel(type, closed) })}
                </Button>
              {/each}
            </div>
          {/if}
        {/each}
      {/key}
      {#if !readonly && mode?.oauth?.grant === "authorizationCode" && redirectUri}
        <div class="space-y-1">
          <p class="text-xs text-muted-foreground">{t("connections.redirectUriHint")}</p>
          <div class="flex min-w-0 items-center gap-1.5">
            <code class="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs" title={redirectUri}
              >{redirectUri}</code
            >
            <CopyAction value={redirectUri} label={t("connections.copyRedirectUri")} />
          </div>
        </div>
      {/if}
      {#if !readonly && mode?.oauth && mode.oauth.grant !== "clientCredentials" && !connection?.oauth?.signedIn}
        <p class="text-xs text-muted-foreground">{t("connections.signInAfterSave")}</p>
      {/if}
    {:else if connection}
      <p class="text-sm text-destructive">{t("connections.typeUnavailable", { type: connection.type })}</p>
    {/if}

    <div class="space-y-1">
      <label for="{uid}-description" class="text-xs font-medium text-muted-foreground">
        {t("connections.description")}
      </label>
      <Input autocomplete="off" id="{uid}-description" type="text" bind:value={description} disabled={readonly} />
    </div>

    <div class="space-y-1">
      <span class="inline-flex items-center gap-1">
        <label for="{uid}-consumers" class="text-xs font-medium text-muted-foreground">
          {t("connections.consumers")}
        </label>
        {#if !readonly}
          <InfoTip text={t("connections.consumersHint")} />
        {/if}
      </span>
      <fieldset disabled={readonly}>
        <ConsumerPatternInput
          id="{uid}-consumers"
          target="connection"
          bind:patterns={consumers}
          placeholder="workflow:daily-report"
        />
      </fieldset>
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
      <p class="text-sm text-destructive" role="alert">{error}</p>
    {/if}
  </div>
{/snippet}

{#snippet actions()}
  {#if onCancel}
    <Button size="sm" variant="outline" onclick={onCancel}>{t(readonly ? "common.close" : "common.cancel")}</Button>
  {/if}
  {#if !readonly}
    <Button size="sm" disabled={saving || !type} onclick={save}>
      {saving ? t("common.saving") : connection ? t("common.save") : inline ? t("common.create") : t("common.add")}
    </Button>
  {/if}
{/snippet}

{#if inline}
  <div class="space-y-3">
    {@render fields()}
    <div class="flex justify-end gap-2">{@render actions()}</div>
  </div>
{:else}
  <Dialog
    open
    title={!connection
      ? t("connections.addTitle")
      : readonly
        ? t("common.detailsOf", { key: connection.name })
        : t("connections.editTitle", { name: connection.name })}
    class="max-w-xl"
    onClose={() => onCancel?.()}
    onSave={saveShortcut}
  >
    {@render fields()}
    {#snippet footer()}
      {@render actions()}
    {/snippet}
  </Dialog>
{/if}
