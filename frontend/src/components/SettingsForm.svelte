<script lang="ts">
import { Tooltip } from "bits-ui";
import ArrowCounterClockwiseIcon from "phosphor-svelte/lib/ArrowCounterClockwiseIcon";
import ArrowUUpLeftIcon from "phosphor-svelte/lib/ArrowUUpLeftIcon";
import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
import FloppyDiskIcon from "phosphor-svelte/lib/FloppyDiskIcon";
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import { Value } from "typebox/value";
import { authFetch } from "$lib/auth";
import ToggleSwitch from "$lib/components/ToggleSwitch.svelte";
import { Button } from "$lib/components/ui/button";
import { t, tx } from "$lib/i18n.svelte";
import { getAvailableItems, getEmptyValue, getEnumOptions, getInputType, getLabel } from "$lib/schemaForm";
import { connectionFieldOf } from "../../../shared/connections";
import ConnectionSelect from "./ConnectionSelect.svelte";
import MultiSelect from "./MultiSelect.svelte";

interface Props {
  /** Extension name for API calls. */
  extensionName: string;
  /** JSON Schema object from the backend. */
  schema: Record<string, unknown>;
  /** Initial persisted values from the backend. */
  initialValues: Record<string, unknown>;
}

let { extensionName, schema, initialValues }: Props = $props();

/** Current form values (mutable state). */
let formValues = $state<Record<string, unknown>>({});

/** Per-field validation errors. */
let fieldErrors = $state<Record<string, string>>({});

/** Global form error message. */
let formError = $state<string | null>(null);

/** Success message after save. */
let success = $state<string | null>(null);

/** Whether the form is currently submitting. */
let submitting = $state(false);

/** Timer for clearing success message. */
let successTimer: ReturnType<typeof setTimeout> | null = null;

/** The last-saved baseline for dirty detection. Updated on save. */
let savedValues = $state<Record<string, unknown>>({});

/** Whether the form has unsaved changes (differs from saved baseline). */
let dirty = $derived.by(() => {
  for (const key of propertyKeys) {
    const current = formValues[key];
    const saved = savedValues[key];
    if (Array.isArray(current) && Array.isArray(saved)) {
      if (current.length !== saved.length || current.some((v, i) => v !== saved[i])) return true;
    } else if (current !== saved) {
      return true;
    }
  }
  return false;
});

/** Whether the form values already match the schema defaults. */
let isDefaults = $derived.by(() => {
  for (const key of propertyKeys) {
    const prop = properties[key]!;
    const defaultVal = prop.default !== undefined ? prop.default : getEmptyValue(prop);
    const current = formValues[key];
    if (Array.isArray(current) && Array.isArray(defaultVal)) {
      if (current.length !== defaultVal.length || current.some((v, i) => v !== defaultVal[i])) return false;
    } else if (current !== defaultVal) {
      return false;
    }
  }
  return true;
});

/** The properties from the schema (reactive derivation). */
const properties = $derived((schema.properties ?? {}) as Record<string, Record<string, unknown>>);

/** Property keys in definition order. */
const propertyKeys = $derived(Object.keys(properties));

// Initialize form values from initialValues + schema defaults
$effect(() => {
  const vals: Record<string, unknown> = {};
  for (const key of propertyKeys) {
    const prop = properties[key]!;
    if (key in initialValues && initialValues[key] !== undefined) {
      vals[key] = initialValues[key];
    } else if (prop.default !== undefined) {
      vals[key] = prop.default;
    } else {
      vals[key] = getEmptyValue(prop);
    }
  }
  formValues = vals;
  savedValues = { ...vals };
});

/**
 * Validate the current form values against the schema using TypeBox 1.x.
 * TypeBox 1.x supports validating raw (deserialized) JSON Schema objects.
 */
function validate(): boolean {
  fieldErrors = {};
  const errors = [...Value.Errors(schema, formValues)];
  if (errors.length === 0) return true;

  for (const err of errors) {
    // Path is like "/maxPayloadSize" — extract the key
    const key = err.instancePath.replace(/^\//, "").split("/")[0];
    if (key && !fieldErrors[key]) {
      fieldErrors[key] = err.message;
    }
  }
  return false;
}

/**
 * Handle form submission.
 */
async function handleSubmit() {
  formError = null;
  success = null;

  if (!validate()) return;

  submitting = true;
  try {
    const res = await authFetch(`/api/extensions/${extensionName}/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(formValues),
    });

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      formError = data.error ?? `HTTP ${res.status}`;
      return;
    }

    success = t("settings.saved");
    savedValues = { ...formValues };
    if (successTimer) clearTimeout(successTimer);
    successTimer = setTimeout(() => (success = null), 3000);
  } catch (err) {
    formError = err instanceof Error ? err.message : t("settings.saveFailed");
  } finally {
    submitting = false;
  }
}

/**
 * Handle value changes and re-validate.
 */
function updateValue(key: string, value: unknown) {
  formValues = { ...formValues, [key]: value };
  // Clear field error on change
  if (fieldErrors[key]) {
    const { [key]: _, ...rest } = fieldErrors;
    fieldErrors = rest;
  }
}

/**
 * Reset all form values to the schema-defined defaults.
 */
function resetToDefaults() {
  const vals: Record<string, unknown> = {};
  for (const key of propertyKeys) {
    const prop = properties[key]!;
    if (prop.default !== undefined) {
      vals[key] = prop.default;
    } else {
      vals[key] = getEmptyValue(prop);
    }
  }
  formValues = vals;
  fieldErrors = {};
  formError = null;
  success = null;
}

/**
 * Revert form values to the last saved state.
 */
function undoChanges() {
  formValues = { ...savedValues };
  fieldErrors = {};
  formError = null;
  success = null;
}

/** Reference to the form element for scoping keyboard shortcuts. */
let formEl = $state<HTMLFormElement | null>(null);

/** Handle Ctrl+Enter and Ctrl+S to save. */
function handleKeydown(event: KeyboardEvent) {
  if (!formEl?.contains(document.activeElement)) return;
  if ((event.ctrlKey || event.metaKey) && (event.key === "Enter" || event.key === "s")) {
    event.preventDefault();
    handleSubmit();
  }
}
</script>

<svelte:window onkeydown={handleKeydown} />

{#snippet infoTip(description: string)}
  <Tooltip.Root delayDuration={0}>
    <Tooltip.Trigger class="inline-flex items-center cursor-help text-muted-foreground/60 hover:text-muted-foreground">
      <InfoIcon class="w-4 h-4" />
    </Tooltip.Trigger>
    <Tooltip.Portal>
      <Tooltip.Content
        class="z-50 max-w-64 rounded-md border border-border px-3 py-2 text-xs text-foreground shadow-md"
        style="background: hsl(var(--popover));"
        sideOffset={4}
        side="top"
      >
        {description}
      </Tooltip.Content>
    </Tooltip.Portal>
  </Tooltip.Root>
{/snippet}

<form
  bind:this={formEl}
  class="space-y-4"
  onsubmit={(e) => {
    e.preventDefault();
    handleSubmit();
  }}
>
  {#each propertyKeys as key (key)}
    {@const prop = properties[key]!}
    {@const inputType = getInputType(prop)}
    {@const label = tx(extensionName, `settings.${key}.title`, getLabel(key, prop))}
    {@const description =
      typeof prop.description === "string" ? tx(extensionName, `settings.${key}.description`, prop.description) : null}
    {@const error = fieldErrors[key]}

    <div class="space-y-1">
      {#if inputType === "boolean"}
        <div class="flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </div>
        <ToggleSwitch
          id="settings-{key}"
          checked={!!formValues[key]}
          onChange={(v) => updateValue(key, v)}
          aria-label={label}
        />
      {:else if inputType === "enum"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <select
          id="settings-{key}"
          class="block w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
          value={String(formValues[key] ?? "")}
          onchange={(e) => updateValue(key, e.currentTarget.value)}
        >
          {#each getEnumOptions(prop) as option (option)}
            <option value={option}>{option}</option>
          {/each}
        </select>
      {:else if inputType === "multiselect"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <MultiSelect
          id="settings-{key}"
          items={prop.availableItems as string[]}
          selected={Array.isArray(formValues[key]) ? (formValues[key] as string[]) : []}
          placeholder={t("schemaForm.selectItems")}
          allowCustom={prop.allowCustomItems === true}
          onchange={(val) => updateValue(key, val)}
        />
      {:else if inputType === "tags"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <input
          id="settings-{key}"
          type="text"
          class="block w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring
            {error ? "border-destructive" : ""}"
          value={Array.isArray(formValues[key]) ? (formValues[key] as string[]).join(", ") : ""}
          placeholder={t("condition.valuesPlaceholder")}
          oninput={(e) => {
            const raw = e.currentTarget.value;
            const items = raw
              .split(",")
              .map((s) => s.trim())
              .filter((s) => s.length > 0);
            updateValue(key, items);
          }}
        >
      {:else if inputType === "number"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <input
          id="settings-{key}"
          type="number"
          class="block w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring
            {error ? "border-destructive" : ""}"
          value={formValues[key] as number}
          min={prop.minimum as number | undefined}
          max={prop.maximum as number | undefined}
          step={(prop.multipleOf as number | undefined) ?? "any"}
          oninput={(e) => updateValue(key, Number(e.currentTarget.value))}
        >
      {:else if inputType === "password"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <input
          id="settings-{key}"
          type="password"
          class="block w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring
            {error ? "border-destructive" : ""}"
          value={String(formValues[key] ?? "")}
          minlength={prop.minLength as number | undefined}
          maxlength={prop.maxLength as number | undefined}
          oninput={(e) => updateValue(key, e.currentTarget.value)}
        >
      {:else if inputType === "textarea"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <textarea
          id="settings-{key}"
          class="block w-full rounded-md border border-border bg-background px-3 py-2 text-sm font-mono leading-relaxed focus:outline-none focus:ring-1 focus:ring-ring resize-y min-h-32
            {error ? "border-destructive" : ""}"
          minlength={prop.minLength as number | undefined}
          maxlength={prop.maxLength as number | undefined}
          rows={8}
          value={String(formValues[key] ?? "")}
          oninput={(e) => updateValue(key, e.currentTarget.value)}
        ></textarea>
      {:else if inputType === "connection"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <ConnectionSelect
          id="settings-{key}"
          class="px-3 py-1.5 text-sm {error ? "border-destructive" : ""}"
          value={String(formValues[key] ?? "")}
          items={getAvailableItems(prop)}
          capabilities={connectionFieldOf(prop)?.capabilities ?? []}
          onchange={(v) => updateValue(key, v)}
        />
      {:else if inputType === "select"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <input
          id="settings-{key}"
          type="text"
          list="settings-{key}-options"
          class="block w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring
            {error ? "border-destructive" : ""}"
          value={String(formValues[key] ?? "")}
          minlength={prop.minLength as number | undefined}
          maxlength={prop.maxLength as number | undefined}
          oninput={(e) => updateValue(key, e.currentTarget.value)}
        >
        <datalist id="settings-{key}-options">
          {#each getAvailableItems(prop) as option (option)}
            <option value={option}></option>
          {/each}
        </datalist>
      {:else if inputType === "text"}
        <span class="inline-flex items-center gap-1.5">
          <label class="text-sm font-medium" for="settings-{key}">{label}</label>
          {#if description}
            {@render infoTip(description)}
          {/if}
        </span>
        <input
          id="settings-{key}"
          type="text"
          class="block w-full rounded-md border border-border bg-background px-3 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring
            {error ? "border-destructive" : ""}"
          value={String(formValues[key] ?? "")}
          minlength={prop.minLength as number | undefined}
          maxlength={prop.maxLength as number | undefined}
          oninput={(e) => updateValue(key, e.currentTarget.value)}
        >
      {:else}
        <span class="text-sm font-medium text-muted-foreground">{label}</span>
        <p class="text-xs text-muted-foreground italic">{t("settings.notConfigurable")}</p>
      {/if}

      {#if error}
        <p class="text-xs text-destructive">{error}</p>
      {/if}
    </div>
  {/each}

  {#if formError}
    <div class="flex items-center gap-2 text-sm text-destructive">
      <WarningIcon class="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>{formError}</span>
    </div>
  {/if}

  {#if success}
    <div class="flex items-center gap-2 text-sm text-green-600 dark:text-green-400">
      <CheckCircleIcon class="w-4 h-4 shrink-0" aria-hidden="true" />
      <span>{success}</span>
    </div>
  {/if}

  <!-- Short labels; on narrow screens whole buttons wrap, never their text -->
  <div class="flex flex-wrap items-center gap-2 pt-2">
    <Button type="submit" disabled={submitting} size="sm" class="gap-1.5 whitespace-nowrap">
      <FloppyDiskIcon class="w-4 h-4" aria-hidden="true" />
      {submitting ? t("common.saving") : t("common.save")}
    </Button>
    <Button
      type="button"
      variant="outline"
      size="sm"
      class="gap-1.5 whitespace-nowrap"
      disabled={!dirty}
      onclick={undoChanges}
    >
      <ArrowUUpLeftIcon class="w-4 h-4" aria-hidden="true" />
      {t("settings.undo")}
    </Button>
    <Button
      type="button"
      variant="outline"
      size="sm"
      class="gap-1.5 whitespace-nowrap"
      disabled={isDefaults}
      onclick={resetToDefaults}
      title={t("settings.resetDefaults")}
      aria-label={t("settings.resetDefaults")}
    >
      <ArrowCounterClockwiseIcon class="w-4 h-4" aria-hidden="true" />
      {t("settings.reset")}
    </Button>
  </div>
</form>
