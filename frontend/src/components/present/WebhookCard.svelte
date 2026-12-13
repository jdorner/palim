<script lang="ts">
import LinkIcon from "phosphor-svelte/lib/LinkIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { proposalString } from "$lib/present/setupCards";
import { generateWebhookSecret, onWebhooksChanged } from "$lib/present/triggerCards";
import { toast } from "$lib/toast.svelte";
import { responseError } from "$lib/utils";
import CopyAction from "../common/CopyAction.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a webhook (DESIGN.md §5.11). An existing webhook shows its
 * receive URL to copy, its authentication and whether it is enabled; a
 * disabled one can be enabled. A missing one shows a form prefilled from the
 * proposal; the user types or generates the secret here, so it never enters
 * the chat. A generated secret stays visible in the card until it is closed,
 * so it can be copied into the sender.
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

/** A webhook as `GET /ext/webhooks/:slug` returns it (never its secret). */
interface WebhookInfo {
  slug: string;
  name: string;
  authType: "hmac-sha256" | "bearer" | "none";
  headerName: string;
  enabled: boolean;
}

/** Shortest secret the API accepts. */
const SECRET_MIN = 8;

const slug = $derived(entry.ref);
const url = $derived(`${window.location.origin}/ext/webhooks/receive/${slug}`);

let webhook = $state<WebhookInfo | null>(null);
let loading = $state(true);
let loaded = $state(false);
let loadError = $state<string | null>(null);

let formName = $state("");
let formAuthType = $state<"hmac-sha256" | "bearer">("hmac-sha256");
let formHeaderName = $state("");
let formSecret = $state("");
/** The secret was generated here, so it is shown in clear text to copy. */
let generated = $state(false);
let saving = $state(false);
let formError = $state<string | null>(null);
let enabling = $state(false);

const canCreate = $derived(identity.can("create", "Trigger"));
const canUpdate = $derived(identity.can("update", "Trigger"));
const uid = $props.id();

/** Fills the form from the proposal. */
function resetForm() {
  const data = entry.data;
  formError = null;
  formName = proposalString(data, "name") ?? slug;
  formAuthType = proposalString(data, "authType") === "bearer" ? "bearer" : "hmac-sha256";
  formHeaderName = proposalString(data, "headerName") ?? "";
  formSecret = "";
  generated = false;
}

let request = 0;
/**
 * Loads the webhook.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const current = slug;
  const id = ++request;
  if (!silent) loading = true;
  try {
    const res = await authFetch(`/ext/webhooks/${encodeURIComponent(current)}`);
    if (id !== request) return;
    if (res.status !== 404 && !res.ok) throw new Error(await responseError(res));
    const found = res.status === 404 ? null : ((await res.json()) as WebhookInfo);
    if (id !== request) return;
    const wasLoaded = loaded;
    webhook = found;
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
  void slug;
  untrack(() => load());
});

const unsubChanged = onWebhooksChanged(() => load(true));
const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  unsubChanged();
  unsubReconnect();
});

/** Creates the webhook from the form. */
async function create() {
  formError = null;
  const name = formName.trim();
  if (!name) {
    formError = t("webhooks.nameRequired");
    return;
  }
  if (formSecret.length < SECRET_MIN) {
    formError = formSecret ? t("webhooks.secretMin") : t("webhooks.secretRequired");
    return;
  }
  saving = true;
  try {
    const res = await authFetch("/ext/webhooks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug,
        name,
        authType: formAuthType,
        secret: formSecret,
        ...(formAuthType === "hmac-sha256" && formHeaderName.trim() ? { headerName: formHeaderName.trim() } : {}),
      }),
    });
    if (!res.ok) throw new Error(await responseError(res));
    toast.success(t("chat.present.webhook.created", { name }));
    note("create");
    await load(true);
  } catch (err) {
    formError = err instanceof Error ? err.message : String(err);
  } finally {
    saving = false;
  }
}

/** Enables a disabled webhook. */
async function enable() {
  if (!webhook || enabling) return;
  enabling = true;
  try {
    const res = await authFetch(`/ext/webhooks/${encodeURIComponent(slug)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    if (!res.ok) throw new Error(await responseError(res));
    note("enable");
    await load(true);
  } catch (err) {
    toast.error(t("chat.present.setup.saveFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    enabling = false;
  }
}
</script>

{#snippet secretToCopy()}
  {#if generated && formSecret}
    <div class="space-y-1">
      <span class="text-xs font-medium text-muted-foreground">{t("webhooks.secret")}</span>
      <div class="flex min-w-0 items-center gap-1.5">
        <code class="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{formSecret}</code>
        <CopyAction value={formSecret} label={t("chat.present.webhook.copySecret")} />
      </div>
      <p class="text-xs text-muted-foreground">{t("chat.present.webhook.copySecretHint")}</p>
    </div>
  {/if}
{/snippet}

<PresentCard
  title={slug}
  summary={entry.summary}
  icon={LinkIcon}
  href={webhook ? "#/webhooks" : undefined}
  loading={loading && !loaded}
>
  {#if loadError && !loaded}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if webhook}
    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <span class="font-medium">{webhook.name}</span>
        {#if webhook.authType === "none"}
          <Badge variant="warning-outline">{t("webhooks.authNoneBadge")}</Badge>
        {:else}
          <Badge variant="outline">{webhook.authType === "bearer" ? t("webhooks.authBearer") : "HMAC-SHA256"}</Badge>
        {/if}
        {#if !webhook.enabled}
          <Badge variant="secondary">{t("chat.present.webhook.disabled")}</Badge>
        {/if}
      </div>
      <div class="flex min-w-0 items-center gap-1.5">
        <span class="shrink-0 text-xs text-muted-foreground">POST</span>
        <code class="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs" title={url}>{url}</code>
        <CopyAction value={url} label={t("webhooks.copyUrl")} />
      </div>
      {#if webhook.authType !== "none" && webhook.headerName}
        <p class="text-xs text-muted-foreground">
          {t("chat.present.webhook.header", { header: webhook.headerName })}
        </p>
      {/if}
      {@render secretToCopy()}
      {#if !webhook.enabled && canUpdate}
        <div class="flex justify-end">
          <Button size="sm" variant="outline" disabled={enabling} onclick={enable}>{t("webhooks.enable")}</Button>
        </div>
      {/if}
    </div>
  {:else if loaded}
    <div class="space-y-3">
      <p class="text-muted-foreground">{t("chat.present.webhook.proposed")}</p>
      {#if canCreate}
        <div class="space-y-1">
          <label for="{uid}-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
          <Input autocomplete="off" id="{uid}-name" type="text" maxlength={200} bind:value={formName} />
        </div>
        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1">
            <label for="{uid}-auth" class="text-xs font-medium text-muted-foreground">{t("webhooks.authType")}</label>
            <NativeSelect id="{uid}-auth" bind:value={formAuthType}>
              <option value="hmac-sha256">HMAC-SHA256</option>
              <option value="bearer">{t("webhooks.authBearer")}</option>
            </NativeSelect>
          </div>
          {#if formAuthType === "hmac-sha256"}
            <div class="space-y-1">
              <label for="{uid}-header" class="text-xs font-medium text-muted-foreground">
                {t("webhooks.headerName")}
              </label>
              <Input
                autocomplete="off"
                id="{uid}-header"
                type="text"
                placeholder="X-Hub-Signature-256"
                bind:value={formHeaderName}
              />
            </div>
          {/if}
        </div>
        <div class="space-y-1">
          <label for="{uid}-secret" class="text-xs font-medium text-muted-foreground">{t("webhooks.secret")}</label>
          <div class="flex gap-2">
            <Input
              autocomplete="new-password"
              id="{uid}-secret"
              type={generated ? "text" : "password"}
              class={generated ? "font-mono" : ""}
              placeholder={t("webhooks.minChars")}
              bind:value={formSecret}
              oninput={() => {
                generated = false;
              }}
            />
            <Button
              size="sm"
              variant="outline"
              onclick={() => {
                formSecret = generateWebhookSecret();
                generated = true;
              }}
              >{t("chat.present.webhook.generate")}</Button
            >
            {#if generated && formSecret}
              <CopyAction value={formSecret} label={t("chat.present.webhook.copySecret")} size="sm" />
            {/if}
          </div>
          {#if generated}
            <p class="text-xs text-muted-foreground">{t("chat.present.webhook.copySecretHint")}</p>
          {/if}
        </div>
        <p class="text-xs text-muted-foreground">
          {t("chat.present.webhook.urlAfterCreate")} <code class="font-mono break-all">{url}</code>
        </p>
        {#if formError}
          <p class="text-sm text-destructive" role="alert">{formError}</p>
        {/if}
        <div class="flex justify-end">
          <Button size="sm" disabled={saving} onclick={create}>
            {saving ? t("common.saving") : t("common.create")}
          </Button>
        </div>
      {:else}
        <p class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</p>
      {/if}
    </div>
  {/if}
</PresentCard>
