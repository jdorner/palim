<!-- Renders the fields of a form (see `shared/forms`). Used by task answers and workflow launchers. -->
<script lang="ts">
import { Checkbox } from "$lib/components/ui/checkbox";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { Textarea } from "$lib/components/ui/textarea";
import { type FormField, isFileField } from "$shared/forms";
import { t } from "../i18n.svelte";
import FileField from "./FileField.svelte";
import type { FileItem, FormUploads } from "./uploads.svelte";

interface Props {
  /** The form fields. */
  fields: FormField[];
  /** Values by key (bound). */
  values: Record<string, unknown>;
  /** Uploads the files of file fields. */
  uploads: FormUploads;
  /** Field errors by key (bound: picking a file clears the error of its field). */
  errors?: Record<string, string>;
  /** Prefilled values that did not fit their field, by key: shown as "Recognized: …". */
  hints?: Record<string, string>;
  /** Disable all inputs. */
  disabled?: boolean;
}

let { fields, values = $bindable(), uploads, errors = $bindable({}), hints = {}, disabled = false }: Props = $props();

/** Adds or removes a choice, keeping the order of the options. */
function toggleChoice(field: FormField, value: string | number, checked: boolean) {
  const current = (values[field.key] as (string | number)[]) ?? [];
  const next = checked ? [...current, value] : current.filter((v) => v !== value);
  values[field.key] = field.options.map((o) => o.value).filter((v) => next.includes(v));
}
</script>

<div class="space-y-4">
  {#each fields as field (field.key)}
    {@const id = `field-${field.key}`}
    {@const invalid = field.key in errors}
    {@const described = {
      "aria-invalid": invalid || undefined,
      "aria-describedby":
        [field.description && `${id}-help`, field.key in hints && `${id}-hint`, invalid && `${id}-error`]
          .filter(Boolean)
          .join(" ") || undefined,
    }}
    <div class="space-y-1">
      {#if field.kind === "multiselect"}
        <fieldset class="space-y-2" {...described} {disabled}>
          <legend class="text-xs font-medium text-muted-foreground">
            {field.label}
            {#if field.required}
              <span class="text-destructive" title={t("form.required")}>*</span>
            {/if}
          </legend>
          {#each field.options as option, i (option.value)}
            {@const optionId = i === 0 ? id : `${id}-${i}`}
            <div class="flex items-center gap-2">
              <Checkbox
                id={optionId}
                checked={((values[field.key] as unknown[]) ?? []).includes(option.value)}
                onCheckedChange={(checked) => toggleChoice(field, option.value, checked === true)}
                {disabled}
              />
              <label class="text-sm" for={optionId}>{option.label}</label>
            </div>
          {/each}
        </fieldset>
      {:else if isFileField(field)}
        <fieldset
          {id}
          tabindex="-1"
          class="space-y-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
          {...described}
        >
          <legend class="text-xs font-medium text-muted-foreground">
            {field.label}
            {#if field.required}
              <span class="text-destructive" title={t("form.required")}>*</span>
            {/if}
          </legend>
          <FileField
            {field}
            items={(values[field.key] as FileItem[] | undefined) ?? []}
            onchange={(items) => {
              values[field.key] = items;
              const { [field.key]: _cleared, ...rest } = errors;
              errors = rest;
            }}
            {uploads}
            {disabled}
          />
        </fieldset>
      {:else if field.kind === "boolean"}
        <div class="flex items-center gap-2">
          <Checkbox {id} bind:checked={values[field.key] as boolean} {disabled} {...described} />
          <label class="text-sm" for={id}>{field.label}</label>
        </div>
      {:else}
        <label class="text-xs font-medium text-muted-foreground" for={id}>
          {field.label}
          {#if field.required}
            <span class="text-destructive" title={t("form.required")}>*</span>
          {/if}
        </label>
        {#if field.kind === "textarea"}
          <Textarea {id} rows={4} bind:value={values[field.key]} {disabled} {invalid} {...described} size="lg" />
        {:else if field.kind === "select"}
          <NativeSelect {id} bind:value={values[field.key]} {disabled} {invalid} {...described} size="lg">
            <option value="">{t("form.choose")}</option>
            {#each field.options as option (option.value)}
              <option value={String(option.value)}>{option.label}</option>
            {/each}
          </NativeSelect>
        {:else if field.kind === "number" || field.kind === "integer"}
          <Input
            {id}
            type="number"
            inputmode={field.kind === "integer" ? "numeric" : "decimal"}
            step={field.kind === "integer" ? 1 : "any"}
            bind:value={values[field.key]}
            {disabled}
            {invalid}
            {...described}
            size="lg"
          />
        {:else if field.kind === "date"}
          <Input {id} type="date" bind:value={values[field.key]} {disabled} {invalid} {...described} size="lg" />
        {:else if field.kind === "datetime"}
          <Input
            {id}
            type="datetime-local"
            bind:value={values[field.key]}
            {disabled}
            {invalid}
            {...described}
            size="lg"
          />
        {:else if field.kind === "text" || field.kind === "email" || field.kind === "url"}
          <Input {id} type={field.kind} bind:value={values[field.key]} {disabled} {invalid} {...described} size="lg" />
        {:else}
          <p class="text-xs text-muted-foreground">{t("form.unsupportedField")}</p>
        {/if}
      {/if}
      {#if field.description}
        <p id="{id}-help" class="text-xs text-muted-foreground">{field.description}</p>
      {/if}
      {#if field.key in hints}
        <p id="{id}-hint" class="warning-box px-2 py-1 text-xs">{t("form.recognized", { value: hints[field.key]! })}</p>
      {/if}
      {#if errors[field.key]}
        <p id="{id}-error" class="text-xs text-destructive" role="alert">{errors[field.key]}</p>
      {/if}
    </div>
  {/each}
</div>
