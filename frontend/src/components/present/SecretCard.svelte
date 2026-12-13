<script lang="ts">
import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
import KeyIcon from "phosphor-svelte/lib/KeyIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { mergeConsumers, proposalConsumers, proposalString } from "$lib/present/setupCards";
import { toast } from "$lib/toast.svelte";
import { formatTimestamp, responseError } from "$lib/utils";
import { missingConsumerPatterns } from "$shared/consumers";
import ConsumerPatternInput from "../connections/ConsumerPatternInput.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a global secret (DESIGN.md §5.11). It never shows or
 * prefills a value: the user types it here, so it never enters the chat. A
 * missing secret shows a form (value, description and consumers prefilled
 * from the proposal) with "Create"; a set one shows its consumers and lets the
 * user change the value or allow the proposed consumers.
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

/** A global secret's metadata, as `GET /api/secrets` lists it. */
interface SecretMeta {
  key: string;
  description?: string;
  consumers: string[];
  updatedAt: number;
}

const key = $derived(entry.ref);
const proposedConsumers = $derived(proposalConsumers(entry.data));

let secret = $state<SecretMeta | null>(null);
let loading = $state(true);
let loaded = $state(false);
let loadError = $state<string | null>(null);

/** The inline form: open for a missing secret, or while changing a set one. */
let changing = $state(false);
let formValue = $state("");
let formDescription = $state("");
let formConsumers = $state<string[]>([]);
let saving = $state(false);
let formError = $state<string | null>(null);
let confirmingAllow = $state(false);

const canWrite = $derived(identity.can("manage", "Secret"));
const missingAccess = $derived(secret ? missingConsumerPatterns(secret.consumers, proposedConsumers) : []);
const uid = $props.id();

/** Fills the form: from the stored secret when changing it, else from the proposal. Never a value. */
function resetForm() {
  formValue = "";
  formError = null;
  formDescription = secret?.description ?? proposalString(entry.data, "description") ?? "";
  const consumers = secret
    ? mergeConsumers(secret.consumers, proposedConsumers)
    : proposedConsumers.length > 0
      ? proposedConsumers
      : ["workflow:*"];
  formConsumers = [...consumers];
}

let request = 0;
/**
 * Loads the secret's metadata.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const current = key;
  const id = ++request;
  if (!silent) loading = true;
  try {
    const res = await authFetch("/api/secrets");
    if (!res.ok) throw new Error(await responseError(res));
    const list = ((await res.json()).secrets ?? []) as SecretMeta[];
    if (id !== request) return;
    const wasLoaded = loaded;
    secret = list.find((entry) => entry.key === current) ?? null;
    loaded = true;
    loadError = null;
    if (!wasLoaded) resetForm();
  } catch (err) {
    if (id === request && !silent) loadError = err instanceof Error ? err.message : String(err);
  } finally {
    if (id === request) loading = false;
  }
}

$effect(() => {
  void key;
  untrack(() => load());
});

const unsubReconnect = onReconnect(() => load(true));
onDestroy(unsubReconnect);

/**
 * Sends a request to the secrets API.
 *
 * @param url - The route
 * @param method - The method
 * @param body - The JSON body
 * @throws {Error} With the server's reason when the request fails
 */
async function send(url: string, method: string, body: unknown) {
  const res = await authFetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await responseError(res));
}

/** Creates the secret, or changes its value, description and consumers. */
async function save() {
  formError = null;
  const creating = secret === null;
  const consumers = [...formConsumers];
  if (creating && formValue.trim() === "") {
    formError = t("secrets.valueEmpty");
    return;
  }
  if (consumers.length === 0) {
    formError = t("globalSecrets.consumerRequired");
    return;
  }
  const description = formDescription.trim();
  saving = true;
  try {
    if (formValue.trim() !== "") {
      await send("/api/secrets", creating ? "POST" : "PUT", {
        secrets: { [key]: formValue },
        consumers,
        ...(description ? { descriptions: { [key]: description } } : {}),
      });
    } else {
      await send(`/api/secrets/${encodeURIComponent(key)}`, "PATCH", { consumers, description: description || null });
    }
    formValue = "";
    changing = false;
    toast.success(t(creating ? "globalSecrets.added" : "globalSecrets.updated", { key }));
    note(creating ? "create" : "update");
    await load(true);
  } catch (err) {
    formError = err instanceof Error ? err.message : String(err);
    // The key may have been created elsewhere meanwhile.
    load(true);
  } finally {
    saving = false;
  }
}

/** Adds the proposed consumers the secret lacks, keeping its value. */
async function allowAccess() {
  if (!secret || saving) return;
  saving = true;
  try {
    await send(`/api/secrets/${encodeURIComponent(key)}`, "PATCH", {
      consumers: [...secret.consumers, ...missingAccess],
      description: secret.description ?? null,
    });
    toast.success(t("globalSecrets.updated", { key }));
    note("allow");
    await load(true);
  } catch (err) {
    toast.error(t("chat.present.setup.saveFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    saving = false;
  }
}
</script>

{#snippet form()}
  <div class="space-y-3">
    <div class="space-y-1">
      <label for="{uid}-value" class="text-xs font-medium text-muted-foreground">
        {t("globalSecrets.value")}
        {#if secret}
          <span class="font-normal">{t("globalSecrets.keepUnchanged")}</span>
        {/if}
      </label>
      <Input
        autocomplete="new-password"
        id="{uid}-value"
        type="password"
        maxlength={4096}
        placeholder={secret ? t("globalSecrets.newValuePlaceholder") : t("globalSecrets.valuePlaceholder")}
        bind:value={formValue}
      />
    </div>
    <div class="space-y-1">
      <label for="{uid}-description" class="text-xs font-medium text-muted-foreground">
        {t("globalSecrets.descriptionLabel")}
      </label>
      <Input autocomplete="off" id="{uid}-description" type="text" maxlength={200} bind:value={formDescription} />
    </div>
    <div class="space-y-1">
      <label for="{uid}-consumers" class="text-xs font-medium text-muted-foreground">
        {t("globalSecrets.consumersLabel")}
      </label>
      <ConsumerPatternInput
        id="{uid}-consumers"
        target="secret"
        bind:patterns={formConsumers}
        placeholder="workflow:*"
      />
    </div>
    {#if formError}
      <p class="text-sm text-destructive" role="alert">{formError}</p>
    {/if}
    <div class="flex justify-end gap-2">
      {#if secret}
        <Button size="sm" variant="outline" onclick={() => (changing = false)}>{t("common.cancel")}</Button>
      {/if}
      <Button size="sm" disabled={saving} onclick={save}>
        {saving ? t("common.saving") : secret ? t("common.save") : t("common.create")}
      </Button>
    </div>
  </div>
{/snippet}

<PresentCard title={key} summary={entry.summary} icon={KeyIcon} loading={loading && !loaded}>
  {#if loadError && !loaded}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if secret}
    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span class="flex items-center gap-1.5">
          <CheckCircleIcon class="w-4 h-4 success-text" aria-hidden="true" />
          {t("chat.present.secret.set")}
        </span>
        <span class="text-xs text-muted-foreground">
          {t("common.updatedAt", { date: formatTimestamp(secret.updatedAt) })}
        </span>
      </div>
      {#if secret.description}
        <p class="text-muted-foreground line-clamp-2">{secret.description}</p>
      {/if}
      <div class="flex min-w-0 flex-wrap items-center gap-1">
        {#each secret.consumers as consumer (consumer)}
          <Badge variant="secondary" class="max-w-full font-mono font-normal" title={consumer}>
            <span class="min-w-0 truncate">{consumer}</span>
          </Badge>
        {/each}
      </div>
      {#if missingAccess.length > 0}
        <p class="text-xs warning-text">
          {t("chat.present.setup.missingAccess", { patterns: missingAccess.join(", ") })}
        </p>
      {/if}
      {#if changing}
        {@render form()}
      {:else if canWrite}
        <div class="flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            onclick={() => {
              resetForm();
              changing = true;
            }}
            >{t("chat.present.secret.change")}</Button
          >
          {#if missingAccess.length > 0}
            <Button size="sm" disabled={saving} onclick={() => (confirmingAllow = true)}>
              {t("chat.present.setup.allow")}
            </Button>
          {/if}
        </div>
      {/if}
    </div>
    <AlertDialog
      open={confirmingAllow}
      title={t("chat.present.setup.allowConfirmTitle")}
      description={t("chat.present.setup.allowConfirmMessage", { patterns: missingAccess.join(", "), name: key })}
      confirmLabel={t("chat.present.setup.allow")}
      cancelLabel={t("common.cancel")}
      confirmVariant="default"
      onConfirm={() => {
        confirmingAllow = false;
        allowAccess();
      }}
      onCancel={() => {
        confirmingAllow = false;
      }}
    />
  {:else if loaded}
    <div class="space-y-3">
      <p class="text-muted-foreground">{t("chat.present.secret.notSet")}</p>
      {#if canWrite}
        {@render form()}
      {:else}
        <p class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</p>
      {/if}
    </div>
  {/if}
</PresentCard>
