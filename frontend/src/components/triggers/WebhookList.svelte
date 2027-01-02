<script lang="ts">
import CopySimpleIcon from "phosphor-svelte/lib/CopySimpleIcon";
import EyeglassesIcon from "phosphor-svelte/lib/EyeglassesIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import { webhookCount } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import IconAction from "$lib/components/IconAction.svelte";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import ToggleSwitch from "$lib/components/ToggleSwitch.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Checkbox } from "$lib/components/ui/checkbox";
import { Dialog } from "$lib/components/ui/dialog";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { ensureOk } from "$lib/http";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { toast } from "$lib/toast.svelte";
import { revealLinked } from "$lib/workflows/graph/revealLinked";
import { PERMISSIONS } from "$shared/auth";
import DeleteButton from "../common/DeleteButton.svelte";
import PermissionNotice from "../common/PermissionNotice.svelte";
import WebhookEndpoint from "./WebhookEndpoint.svelte";

interface Props {
  /** The entry the page was linked to (e.g. from a workflow's trigger), marked and scrolled to. */
  linkedRef?: string | null;
}

let { linkedRef = null }: Props = $props();

interface Webhook {
  slug: string;
  name: string;
  authType: string;
  headerName: string;
  enabled: boolean;
  createdAt: number;
}

/**
 * Display label for a webhook auth type (not used for `none`, which has its own badge).
 * @param authType - Auth type (`bearer`, `hmac-sha256`)
 * @returns The label
 */
function authTypeLabel(authType: string): string {
  return authType === "bearer" ? t("webhooks.authBearer") : authType.toUpperCase();
}

let webhooks = $state<Webhook[]>([]);
let sortedWebhooks = $derived([...webhooks].sort((a, b) => a.slug.localeCompare(b.slug)));
let loading = $state(true);
let error = $state<string | null>(null);
let errorDetail = $state<string | null>(null);

/** Whether the user may change triggers: one permission covers creating, changing and deleting them. */
const canWrite = $derived(identity.can("update", "Trigger"));

let formMode = $state<"create" | "edit" | null>(null);
let editingSlug = $state<string | null>(null);

let formSlug = $state("");
let formName = $state("");
let formAuthType = $state<"hmac-sha256" | "bearer" | "none">("hmac-sha256");
let formSecret = $state("");
let formHeaderName = $state("");
let formEnabled = $state(true);
let formError = $state<string | null>(null);
let submitting = $state(false);

const NO_AUTH_WARNING = $derived(t("webhooks.noAuthWarning"));

async function fetchWebhooks() {
  loading = true;
  error = null;
  errorDetail = null;
  try {
    const res = await authFetch("/ext/webhooks");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    webhooks = await res.json();
    webhookCount.set(webhooks.length);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    errorDetail = msg || t("common.unknownError");
    if (msg.includes("Failed to fetch") || msg.includes("502") || msg.includes("503") || msg.includes("NetworkError")) {
      error = t("common.serverUnreachable");
    } else {
      error = t("webhooks.loadFailed");
    }
  } finally {
    loading = false;
  }
}

/** Drops a deleted webhook from the list (the DELETE itself is sent by DeleteButton). */
function removeWebhook(slug: string) {
  webhooks = webhooks.filter((w) => w.slug !== slug);
  webhookCount.set(webhooks.length);
  if (editingSlug === slug) resetForm();
}

function openCreateForm() {
  resetForm();
  formMode = "create";
}

function openEditForm(webhook: Webhook) {
  formMode = "edit";
  editingSlug = webhook.slug;
  formSlug = webhook.slug;
  formName = webhook.name;
  formAuthType = webhook.authType as "hmac-sha256" | "bearer" | "none";
  formSecret = "";
  formHeaderName = webhook.headerName || "";
  formEnabled = webhook.enabled;
  formError = null;
}

function duplicateWebhook(webhook: Webhook) {
  resetForm();
  formMode = "create";
  formSlug = `${webhook.slug}-copy`;
  formName = `${webhook.name} (copy)`;
  formAuthType = webhook.authType as "hmac-sha256" | "bearer" | "none";
}

async function submitForm() {
  formError = null;

  if (formMode === "create") {
    if (!formSlug || !formName) {
      formError = t("webhooks.slugNameRequired");
      return;
    }
    if (formAuthType !== "none") {
      if (!formSecret) {
        formError = t("webhooks.secretRequired");
        return;
      }
      if (formSecret.length < 8) {
        formError = t("webhooks.secretMin");
        return;
      }
    }
  } else {
    if (!formName) {
      formError = t("webhooks.nameRequired");
      return;
    }
    if (formAuthType !== "none" && formSecret && formSecret.length < 8) {
      formError = t("webhooks.secretMinKeep");
      return;
    }
  }

  submitting = true;
  try {
    if (formMode === "create") {
      const res = await authFetch("/ext/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: formSlug,
          name: formName,
          authType: formAuthType,
          secret: formAuthType === "none" ? "" : formSecret,
          ...(formAuthType === "hmac-sha256" && formHeaderName ? { headerName: formHeaderName } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        formError = body.error || `HTTP ${res.status}`;
        return;
      }
    } else {
      const updates: Record<string, unknown> = {
        name: formName,
        authType: formAuthType,
        enabled: formEnabled,
      };
      if (formSecret) updates.secret = formSecret;
      if (formAuthType === "hmac-sha256") updates.headerName = formHeaderName || undefined;
      const res = await authFetch(`/ext/webhooks/${editingSlug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const body = await res.json();
      if (!res.ok) {
        formError = body.error || `HTTP ${res.status}`;
        return;
      }
    }
    await fetchWebhooks();
    resetForm();
  } catch (err) {
    formError = err instanceof Error ? err.message : t("chat.requestFailed");
  } finally {
    submitting = false;
  }
}

function resetForm() {
  formMode = null;
  editingSlug = null;
  formSlug = "";
  formName = "";
  formAuthType = "hmac-sha256";
  formSecret = "";
  formHeaderName = "";
  formEnabled = true;
  formError = null;
}

/** Ctrl/Cmd+S in the dialog: submit unless a save is already running. */
function saveShortcut() {
  if (canWrite && !submitting) submitForm();
}

async function toggleEnabled(webhook: Webhook) {
  const newEnabled = !webhook.enabled;
  try {
    await ensureOk(
      await authFetch(`/ext/webhooks/${webhook.slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: newEnabled }),
      }),
    );
    webhooks = webhooks.map((w) => (w.slug === webhook.slug ? { ...w, enabled: newEnabled } : w));
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.updateFailed"));
  }
}

$effect(() => {
  fetchWebhooks();
});
</script>

<!-- Row actions: Duplicate, Edit, Delete rightmost -->
{#snippet actions(webhook: Webhook)}
  {#if canWrite}
    <IconAction label={t("common.duplicate")} icon={CopySimpleIcon} onclick={() => duplicateWebhook(webhook)} />
    <IconAction label={t("common.edit")} icon={PencilSimpleIcon} onclick={() => openEditForm(webhook)} />
    <DeleteButton
      url="/ext/webhooks/{webhook.slug}"
      confirmTitle={t("webhooks.deleteTitle")}
      confirmMessage={t("webhooks.deleteConfirm", { name: webhook.name })}
      iconOnly
      onDeleted={() => removeWebhook(webhook.slug)}
    />
  {:else}
    <IconAction label={t("common.details")} icon={EyeglassesIcon} onclick={() => openEditForm(webhook)} />
  {/if}
{/snippet}

<div class="space-y-4">
  <PermissionNotice needs={[PERMISSIONS.TRIGGERS_WRITE]} />
  {#if canWrite}
    <div class="flex items-center justify-between">
      <Button size="sm" onclick={openCreateForm}>
        <PlusIcon size={14} class="mr-1.5" aria-hidden="true" />
        {t("webhooks.new")}
      </Button>
    </div>
  {/if}

  {#if loading}
    <LoadingIndicator />
  {:else if error}
    <div class="error-card">
      <p class="error-card-message">{error}</p>
      {#if errorDetail}
        <p class="error-card-detail">{errorDetail}</p>
      {/if}
    </div>
  {:else if webhooks.length === 0}
    <p class="text-sm text-muted-foreground">{t("webhooks.empty")}</p>
  {:else}
    <!-- Mobile & Tablet: Card layout -->
    <div class="responsive-cards">
      {#each sortedWebhooks as webhook (webhook.slug)}
        <div class="rounded-md border border-border p-4 space-y-3" {@attach revealLinked(linkedRef === webhook.slug)}>
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="font-medium block">{webhook.name}</span>
              <p class="text-xs text-muted-foreground mt-0.5 font-mono truncate">{webhook.slug}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              {#if webhook.authType === "none"}
                <Badge title={NO_AUTH_WARNING} variant="warning-outline" aria-label={NO_AUTH_WARNING}
                  >{t("webhooks.authNoneBadge")}</Badge
                >
              {:else}
                <Badge variant="outline">{authTypeLabel(webhook.authType)}</Badge>
              {/if}
              <ToggleSwitch
                checked={webhook.enabled}
                disabled={!canWrite}
                onChange={() => toggleEnabled(webhook)}
                aria-label={webhook.enabled ? t("webhooks.disable") : t("webhooks.enable")}
              />
            </div>
          </div>

          <div class="flex min-w-0 items-center gap-1.5 text-sm">
            <span class="shrink-0">{t("webhooks.endpoint")}</span>
            <WebhookEndpoint slug={webhook.slug} />
          </div>

          <hr>

          <div class="flex flex-wrap items-center gap-2">
            {@render actions(webhook)}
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
            <TableHead>{t("webhooks.colEndpoint")}</TableHead>
            <TableHead>{t("webhooks.colAuth")}</TableHead>
            <TableHead class="text-center">{t("webhooks.enabled")}</TableHead>
            <TableHead class="text-center">{t("common.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each sortedWebhooks as webhook (webhook.slug)}
            <TableRow {@attach revealLinked(linkedRef === webhook.slug)}>
              <TableCell>
                <span class="font-medium">{webhook.name}</span>
                <p class="text-xs text-muted-foreground mt-0.5 font-mono">
                  {webhook.slug}
                </p>
              </TableCell>
              <TableCell>
                <div class="flex min-w-0 items-center gap-1.5">
                  <WebhookEndpoint slug={webhook.slug} />
                </div>
              </TableCell>
              <TableCell>
                {#if webhook.authType === "none"}
                  <div class="flex items-center gap-1.5">
                    <Badge title={NO_AUTH_WARNING} variant="warning-outline" aria-label={NO_AUTH_WARNING}
                      >{t("webhooks.authNoneBadge")}</Badge
                    >
                    <span title={NO_AUTH_WARNING}>
                      <WarningIcon size={14} class="warning-text shrink-0" aria-label={NO_AUTH_WARNING} />
                    </span>
                  </div>
                {:else}
                  <Badge variant="outline">{authTypeLabel(webhook.authType)}</Badge>
                {/if}
              </TableCell>
              <TableCell class="text-center">
                <ToggleSwitch
                  checked={webhook.enabled}
                  disabled={!canWrite}
                  onChange={() => toggleEnabled(webhook)}
                  aria-label={webhook.enabled ? t("webhooks.disable") : t("webhooks.enable")}
                />
              </TableCell>
              <TableCell class="text-right w-1">
                <div class="inline-flex items-center justify-end gap-1 flex-nowrap">
                  {@render actions(webhook)}
                </div>
              </TableCell>
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</div>

<Dialog
  open={formMode !== null}
  title={formMode === "create"
    ? t("webhooks.createTitle")
    : t(canWrite ? "globalSecrets.editTitle" : "common.detailsOf", { key: editingSlug })}
  class="max-w-lg"
  onClose={resetForm}
  onSave={saveShortcut}
>
  <fieldset disabled={!canWrite}>
    <div class="space-y-3">
      {#if formMode === "create"}
        <div class="space-y-1">
          <label for="wh-slug" class="text-xs font-medium text-muted-foreground">{t("webhooks.slug")}</label>
          <Input
            autocomplete="off"
            id="wh-slug"
            type="text"
            bind:value={formSlug}
            placeholder="my-webhook"
            pattern="^[a-z0-9][a-z0-9\-]*$"
          />
        </div>
      {/if}

      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1">
          <label for="wh-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
          <Input
            autocomplete="off"
            id="wh-name"
            type="text"
            bind:value={formName}
            placeholder={t("webhooks.namePlaceholder")}
          />
        </div>
        <div class="flex items-center gap-2 pt-5">
          <Checkbox id="wh-enabled" bind:checked={formEnabled} />
          <label for="wh-enabled" class="text-sm">{t("webhooks.enabled")}</label>
        </div>
      </div>

      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1">
          <label for="wh-auth" class="text-xs font-medium text-muted-foreground">{t("webhooks.authType")}</label>
          <NativeSelect id="wh-auth" bind:value={formAuthType}>
            <option value="none">{t("webhooks.authNone")}</option>
            <option value="bearer">{t("webhooks.authBearer")}</option>
            <option value="hmac-sha256">HMAC-SHA256</option>
          </NativeSelect>
        </div>
        {#if formAuthType === "hmac-sha256"}
          <div class="space-y-1">
            <label for="wh-header" class="text-xs font-medium text-muted-foreground">{t("webhooks.headerName")}</label>
            <Input
              autocomplete="off"
              id="wh-header"
              type="text"
              bind:value={formHeaderName}
              placeholder="X-Hub-Signature-256"
            />
            <p class="text-xs text-muted-foreground">{t("webhooks.headerDefault")}</p>
          </div>
        {:else}
          <div class="space-y-1"></div>
        {/if}
      </div>

      {#if canWrite && formAuthType !== "none"}
        <div class="grid grid-cols-2 gap-3">
          <div class="space-y-1">
            <label for="wh-secret" class="text-xs font-medium text-muted-foreground">
              {t("webhooks.secret")}
              {formMode === "edit" ? t("webhooks.keepCurrent") : ""}
            </label>
            <Input
              autocomplete="new-password"
              id="wh-secret"
              type="password"
              bind:value={formSecret}
              placeholder={formMode === "edit" ? t("webhooks.unchanged") : t("webhooks.minChars")}
            />
          </div>
          <div class="space-y-1"></div>
        </div>
      {/if}

      {#if formAuthType === "none"}
        <div class="warning-banner">
          <WarningIcon size={14} class="shrink-0" aria-hidden="true" />
          <span class="text-xs font-medium">{NO_AUTH_WARNING}</span>
        </div>
      {/if}

      {#if formError}
        <p class="text-sm text-destructive" role="alert">{formError}</p>
      {/if}
    </div>
  </fieldset>
  {#snippet footer()}
    <Button size="sm" variant="outline" onclick={resetForm}>{t(canWrite ? "common.cancel" : "common.close")}</Button>
    {#if canWrite}
      <Button size="sm" disabled={submitting} onclick={submitForm}>
        {submitting ? t("common.saving") : formMode === "create" ? t("common.create") : t("common.save")}
      </Button>
    {/if}
  {/snippet}
</Dialog>
