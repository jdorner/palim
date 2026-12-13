<script lang="ts">
import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { proposalString } from "$lib/present/setupCards";
import { toast } from "$lib/toast.svelte";
import { formatTimestamp, responseError } from "$lib/utils";
import type { GlobalVariableEntry } from "$shared/variables";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a global variable (DESIGN.md §5.11). A missing variable shows
 * a form prefilled from the proposal with "Create"; a set one shows its value
 * (and the proposed value when it differs) and can be changed in place.
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

/** Longest value the API accepts. */
const MAX_VALUE_LEN = 65536;

const key = $derived(entry.ref);
const proposedValue = $derived(proposalString(entry.data, "value"));

let variable = $state<GlobalVariableEntry | null>(null);
let loading = $state(true);
let loaded = $state(false);
let loadError = $state<string | null>(null);

let changing = $state(false);
let formValue = $state("");
let formDescription = $state("");
let saving = $state(false);
let formError = $state<string | null>(null);

const canWrite = $derived(identity.can("manage", "Variable"));
const uid = $props.id();

/** Fills the form: the proposed value first, else the stored one. */
function resetForm() {
  formError = null;
  formValue = proposedValue ?? variable?.value ?? "";
  formDescription = variable?.description ?? proposalString(entry.data, "description") ?? "";
}

let request = 0;
/**
 * Loads the variable.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const current = key;
  const id = ++request;
  if (!silent) loading = true;
  try {
    const res = await authFetch("/api/variables");
    if (!res.ok) throw new Error(await responseError(res));
    const list = ((await res.json()).variables ?? []) as GlobalVariableEntry[];
    if (id !== request) return;
    const wasLoaded = loaded;
    variable = list.find((entry) => entry.key === current) ?? null;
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

/** Creates or changes the variable. */
async function save() {
  formError = null;
  const creating = variable === null;
  if (formValue.trim() === "") {
    formError = t("secrets.valueEmpty");
    return;
  }
  if (formValue.length > MAX_VALUE_LEN) {
    formError = t("variables.valueTooLong", { max: MAX_VALUE_LEN });
    return;
  }
  const description = formDescription.trim();
  saving = true;
  try {
    const res = await authFetch("/api/variables", {
      method: creating ? "POST" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        variables: { [key]: formValue },
        ...(description ? { descriptions: { [key]: description } } : {}),
      }),
    });
    if (!res.ok) throw new Error(await responseError(res));
    changing = false;
    toast.success(t(creating ? "variables.added" : "variables.updated", { key }));
    note(creating ? "create" : "update");
    await load(true);
  } catch (err) {
    formError = err instanceof Error ? err.message : String(err);
    load(true);
  } finally {
    saving = false;
  }
}
</script>

{#snippet form()}
  <div class="space-y-3">
    <div class="space-y-1">
      <label for="{uid}-value" class="text-xs font-medium text-muted-foreground">{t("globalSecrets.value")}</label>
      <Input
        autocomplete="off"
        id="{uid}-value"
        type="text"
        class="font-mono"
        maxlength={MAX_VALUE_LEN}
        placeholder={t("variables.valuePlaceholder")}
        bind:value={formValue}
      />
    </div>
    <div class="space-y-1">
      <label for="{uid}-description" class="text-xs font-medium text-muted-foreground">
        {t("globalSecrets.descriptionLabel")}
      </label>
      <Input autocomplete="off" id="{uid}-description" type="text" maxlength={1024} bind:value={formDescription} />
    </div>
    {#if formError}
      <p class="text-sm text-destructive" role="alert">{formError}</p>
    {/if}
    <div class="flex justify-end gap-2">
      {#if variable}
        <Button size="sm" variant="outline" onclick={() => (changing = false)}>{t("common.cancel")}</Button>
      {/if}
      <Button size="sm" disabled={saving} onclick={save}>
        {saving ? t("common.saving") : variable ? t("common.save") : t("common.create")}
      </Button>
    </div>
  </div>
{/snippet}

<PresentCard title={key} summary={entry.summary} icon={BracketsCurlyIcon} loading={loading && !loaded}>
  {#if loadError && !loaded}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if variable}
    <div class="space-y-3">
      {#if changing}
        {@render form()}
      {:else}
        <p class="font-mono break-all">{variable.value}</p>
        {#if variable.description}
          <p class="text-muted-foreground line-clamp-2">{variable.description}</p>
        {/if}
        {#if proposedValue !== undefined && proposedValue !== variable.value}
          <p class="text-xs text-muted-foreground">
            {t("chat.present.variable.proposed")} <span class="font-mono break-all">{proposedValue}</span>
          </p>
        {/if}
        <div class="flex flex-wrap items-center gap-2">
          <span class="flex-1 text-xs text-muted-foreground">
            {t("common.updatedAt", { date: formatTimestamp(variable.updatedAt) })}
          </span>
          {#if canWrite}
            <Button
              size="sm"
              variant="outline"
              onclick={() => {
                resetForm();
                changing = true;
              }}
              >{t("common.edit")}</Button
            >
          {/if}
        </div>
      {/if}
    </div>
  {:else if loaded}
    <div class="space-y-3">
      <p class="text-muted-foreground">{t("chat.present.variable.notSet")}</p>
      {#if canWrite}
        {@render form()}
      {:else}
        <p class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</p>
      {/if}
    </div>
  {/if}
</PresentCard>
