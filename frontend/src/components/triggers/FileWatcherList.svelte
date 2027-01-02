<script lang="ts">
import EyeglassesIcon from "phosphor-svelte/lib/EyeglassesIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import { fileWatcherCount } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import IconAction from "$lib/components/IconAction.svelte";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import MultiSelect from "$lib/components/MultiSelect.svelte";
import ToggleSwitch from "$lib/components/ToggleSwitch.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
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

interface Props {
  /** The entry the page was linked to (e.g. from a workflow's trigger), marked and scrolled to. */
  linkedRef?: string | null;
}

let { linkedRef = null }: Props = $props();

const ALL_EVENT_TYPES = ["new", "change", "delete"];

interface FileWatcher {
  slug: string;
  name: string;
  path: string;
  patterns: string[];
  events: string[];
  recursive: boolean;
  processExisting: boolean;
  enabled: boolean;
  createdAt: number;
}

let watchers = $state<FileWatcher[]>([]);
let sortedWatchers = $derived([...watchers].sort((a, b) => a.slug.localeCompare(b.slug)));
let loading = $state(true);
let error = $state<string | null>(null);
let errorDetail = $state<string | null>(null);

/** Whether the user may change triggers: one permission covers creating, changing and deleting them. */
const canWrite = $derived(identity.can("update", "Trigger"));

let formMode = $state<"create" | "edit" | null>(null);
let editingSlug = $state<string | null>(null);

let formSlug = $state("");
let formName = $state("");
let formPath = $state("");
let formPatterns = $state("");
let formEvents = $state<string[]>(["new"]);
let formRecursive = $state(false);
let formProcessExisting = $state(false);
let formEnabled = $state(true);
let formError = $state<string | null>(null);
let submitting = $state(false);

async function fetchWatchers() {
  loading = true;
  error = null;
  errorDetail = null;
  try {
    const res = await authFetch("/ext/filewatcher");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    watchers = await res.json();
    fileWatcherCount.set(watchers.length);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    errorDetail = msg || t("common.unknownError");
    if (msg.includes("Failed to fetch") || msg.includes("502") || msg.includes("503") || msg.includes("NetworkError")) {
      error = t("common.serverUnreachable");
    } else {
      error = t("fileWatchers.loadFailed");
    }
  } finally {
    loading = false;
  }
}

/** Drops a deleted watcher from the list (the DELETE itself is sent by DeleteButton). */
function removeWatcher(slug: string) {
  watchers = watchers.filter((w) => w.slug !== slug);
  fileWatcherCount.set(watchers.length);
  if (editingSlug === slug) resetForm();
}

function openCreateForm() {
  resetForm();
  formMode = "create";
}

function openEditForm(watcher: FileWatcher) {
  formMode = "edit";
  editingSlug = watcher.slug;
  formSlug = watcher.slug;
  formName = watcher.name;
  formPath = watcher.path;
  formPatterns = watcher.patterns.join(", ");
  formEvents = watcher.events?.length ? [...watcher.events] : ["new"];
  formRecursive = watcher.recursive;
  formProcessExisting = watcher.processExisting;
  formEnabled = watcher.enabled;
  formError = null;
}

function parsePatterns(raw: string): string[] {
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

async function submitForm() {
  formError = null;

  const patterns = parsePatterns(formPatterns);

  if (formMode === "create") {
    if (!formSlug || !formName || !formPath || patterns.length === 0) {
      formError = t("fileWatchers.requiredCreate");
      return;
    }
  } else {
    if (!formName || !formPath || patterns.length === 0) {
      formError = t("fileWatchers.requiredEdit");
      return;
    }
  }

  if (formEvents.length === 0) {
    formError = t("fileWatchers.eventRequired");
    return;
  }

  submitting = true;
  try {
    if (formMode === "create") {
      const res = await authFetch("/ext/filewatcher", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          slug: formSlug,
          name: formName,
          path: formPath,
          patterns,
          events: formEvents,
          recursive: formRecursive,
          processExisting: formProcessExisting,
          enabled: formEnabled,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        formError = body.error || `HTTP ${res.status}`;
        return;
      }
    } else {
      const res = await authFetch(`/ext/filewatcher/${editingSlug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formName,
          path: formPath,
          patterns,
          events: formEvents,
          recursive: formRecursive,
          processExisting: formProcessExisting,
          enabled: formEnabled,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        formError = body.error || `HTTP ${res.status}`;
        return;
      }
    }
    await fetchWatchers();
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
  formPath = "";
  formPatterns = "";
  formEvents = ["new"];
  formRecursive = false;
  formProcessExisting = false;
  formEnabled = true;
  formError = null;
}

async function toggleEnabled(watcher: FileWatcher) {
  const newEnabled = !watcher.enabled;
  try {
    await ensureOk(
      await authFetch(`/ext/filewatcher/${watcher.slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: newEnabled }),
      }),
    );
    watchers = watchers.map((w) => (w.slug === watcher.slug ? { ...w, enabled: newEnabled } : w));
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.updateFailed"));
  }
}

/** Ctrl/Cmd+S in the dialog: submit unless a save is already running. */
function saveShortcut() {
  if (canWrite && !submitting) submitForm();
}

$effect(() => {
  fetchWatchers();
});
</script>

<!-- Row actions: Edit, Delete rightmost -->
{#snippet actions(watcher: FileWatcher)}
  {#if canWrite}
    <IconAction label={t("common.edit")} icon={PencilSimpleIcon} onclick={() => openEditForm(watcher)} />
    <DeleteButton
      url="/ext/filewatcher/{watcher.slug}"
      confirmTitle={t("fileWatchers.deleteTitle")}
      confirmMessage={t("fileWatchers.deleteConfirm", { name: watcher.name })}
      iconOnly
      onDeleted={() => removeWatcher(watcher.slug)}
    />
  {:else}
    <IconAction label={t("common.details")} icon={EyeglassesIcon} onclick={() => openEditForm(watcher)} />
  {/if}
{/snippet}

<div class="space-y-4">
  <PermissionNotice needs={[PERMISSIONS.TRIGGERS_WRITE]} />
  {#if canWrite}
    <div class="flex items-center justify-between">
      <Button size="sm" onclick={openCreateForm}>
        <PlusIcon size={14} class="mr-1.5" aria-hidden="true" />
        {t("fileWatchers.new")}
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
  {:else if watchers.length === 0}
    <p class="text-sm text-muted-foreground">{t("fileWatchers.empty")}</p>
  {:else}
    <!-- Mobile & Tablet: Card layout -->
    <div class="responsive-cards">
      {#each sortedWatchers as watcher (watcher.slug)}
        <div class="rounded-md border border-border p-4 space-y-3" {@attach revealLinked(linkedRef === watcher.slug)}>
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="font-medium block">{watcher.name}</span>
              <p class="text-xs text-muted-foreground mt-0.5 font-mono truncate">{watcher.slug}</p>
            </div>
            <ToggleSwitch
              checked={watcher.enabled}
              disabled={!canWrite}
              onChange={() => toggleEnabled(watcher)}
              aria-label={watcher.enabled ? t("fileWatchers.disable") : t("fileWatchers.enable")}
            />
          </div>

          <div class="text-sm space-y-1">
            <div class="flex items-center gap-2">
              {t("fileWatchers.pathLabel")}<span class="font-mono text-xs text-muted-foreground">{watcher.path}</span>
              {#if watcher.recursive}
                <Badge variant="outline">{t("fileWatchers.recursiveBadge")}</Badge>
              {/if}
            </div>
            <span>{t("fileWatchers.patternsLabel")}</span>
            {#each watcher.patterns as pattern}
              <Badge variant="secondary" class="font-mono font-normal ml-2">{pattern}</Badge>
            {/each}
            <div class="flex items-center gap-1 mt-1">
              <span>{t("fileWatchers.eventsLabel")}</span>
              {#each watcher.events ?? ["new"] as event}
                <Badge variant="secondary" class="ml-1 font-normal"
                  >{t(`fileWatchers.event.${event}` as "fileWatchers.event.new", { default: event })}</Badge
                >
              {/each}
            </div>
          </div>

          <hr>

          <div class="flex flex-wrap items-center gap-2">
            {@render actions(watcher)}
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
            <TableHead>{t("fileWatchers.colPath")}</TableHead>
            <TableHead>{t("fileWatchers.colPatterns")}</TableHead>
            <TableHead>{t("fileWatchers.colEvents")}</TableHead>
            <TableHead class="text-center">{t("webhooks.enabled")}</TableHead>
            <TableHead class="text-center">{t("common.actions")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each sortedWatchers as watcher (watcher.slug)}
            <TableRow {@attach revealLinked(linkedRef === watcher.slug)}>
              <TableCell>
                <span class="font-medium">{watcher.name}</span>
                <p class="text-xs text-muted-foreground mt-0.5 font-mono">{watcher.slug}</p>
              </TableCell>
              <TableCell class="font-mono text-xs">
                {watcher.path}
                {#if watcher.recursive}
                  <Badge variant="outline" class="ml-2">{t("fileWatchers.recursiveBadge")}</Badge>
                {/if}
              </TableCell>
              <TableCell>
                <div class="flex flex-wrap gap-1">
                  {#each watcher.patterns as pattern}
                    <Badge variant="secondary" class="font-mono font-normal">{pattern}</Badge>
                  {/each}
                </div>
              </TableCell>
              <TableCell>
                <div class="flex flex-wrap gap-1">
                  {#each watcher.events ?? ["new"] as event}
                    <Badge variant="secondary" class="font-normal"
                      >{t(`fileWatchers.event.${event}` as "fileWatchers.event.new", { default: event })}</Badge
                    >
                  {/each}
                </div>
              </TableCell>
              <TableCell class="text-center">
                <ToggleSwitch
                  checked={watcher.enabled}
                  disabled={!canWrite}
                  onChange={() => toggleEnabled(watcher)}
                  aria-label={watcher.enabled ? t("fileWatchers.disable") : t("fileWatchers.enable")}
                />
              </TableCell>
              <TableCell class="text-right w-1">
                <div class="inline-flex items-center justify-end gap-1 flex-nowrap">
                  {@render actions(watcher)}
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
    ? t("fileWatchers.createTitle")
    : t(canWrite ? "globalSecrets.editTitle" : "common.detailsOf", { key: editingSlug })}
  class="max-w-lg"
  onClose={resetForm}
  onSave={saveShortcut}
>
  <fieldset disabled={!canWrite}>
    <div class="space-y-3">
      {#if formMode === "create"}
        <div class="space-y-1">
          <label for="fw-slug" class="text-xs font-medium text-muted-foreground">{t("webhooks.slug")}</label>
          <Input
            autocomplete="off"
            id="fw-slug"
            type="text"
            bind:value={formSlug}
            placeholder="inbox-ocr"
            pattern="^[a-z0-9][a-z0-9\-]*$"
          />
        </div>
      {/if}

      <div class="grid grid-cols-2 gap-3">
        <div class="space-y-1">
          <label for="fw-name" class="text-xs font-medium text-muted-foreground">{t("common.name")}</label>
          <Input
            autocomplete="off"
            id="fw-name"
            type="text"
            bind:value={formName}
            placeholder={t("fileWatchers.namePlaceholder")}
          />
        </div>
        <div class="space-y-1">
          <label for="fw-path" class="text-xs font-medium text-muted-foreground">{t("fileWatchers.path")}</label>
          <Input autocomplete="off" id="fw-path" type="text" bind:value={formPath} placeholder="inbox" />
        </div>
      </div>

      <div class="space-y-1">
        <label for="fw-patterns" class="text-xs font-medium text-muted-foreground">
          {t("fileWatchers.patterns")}
        </label>
        <Input
          autocomplete="off"
          id="fw-patterns"
          type="text"
          bind:value={formPatterns}
          placeholder="*.png, *.jpg, *.pdf"
        />
      </div>

      <div class="space-y-1">
        <label for="fw-event-types" class="text-xs font-medium text-muted-foreground"
          >{t("fileWatchers.eventTypes")}</label
        >
        <MultiSelect
          id="fw-event-types"
          items={ALL_EVENT_TYPES}
          bind:selected={formEvents}
          placeholder={t("fileWatchers.selectEvents")}
          labelFor={(event) => t(`fileWatchers.event.${event}` as "fileWatchers.event.new", { default: event })}
        />
      </div>

      <div class="grid grid-cols-3 gap-3">
        <div class="space-y-1">
          <label for="fw-recursive" class="text-xs font-medium text-muted-foreground"
            >{t("fileWatchers.recursive")}</label
          >
          <NativeSelect id="fw-recursive" bind:value={formRecursive}>
            <option value={false}>{t("common.no")}</option>
            <option value={true}>{t("common.yes")}</option>
          </NativeSelect>
        </div>
        <div class="space-y-1">
          <label for="fw-existing" class="text-xs font-medium text-muted-foreground"
            >{t("fileWatchers.processExisting")}</label
          >
          <NativeSelect id="fw-existing" bind:value={formProcessExisting}>
            <option value={false}>{t("common.no")}</option>
            <option value={true}>{t("common.yes")}</option>
          </NativeSelect>
        </div>
        <div class="space-y-1">
          <label for="fw-enabled" class="text-xs font-medium text-muted-foreground">{t("webhooks.enabled")}</label>
          <NativeSelect id="fw-enabled" bind:value={formEnabled}>
            <option value={true}>{t("common.yes")}</option>
            <option value={false}>{t("common.no")}</option>
          </NativeSelect>
        </div>
      </div>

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
