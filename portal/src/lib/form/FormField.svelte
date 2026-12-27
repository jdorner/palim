<!-- One field of a form (see `shared/forms`), with its label, help, hint and error. -->
<script lang="ts">
import { Checkbox } from "$lib/components/ui/checkbox";
import { type FieldBlock, type FormField, isFileField, type TableState } from "$shared/forms";
import { t } from "../i18n.svelte";
import FieldControl from "./FieldControl.svelte";
import FileField from "./FileField.svelte";
import TableField from "./TableField.svelte";
import type { FileItem, FormUploads } from "./uploads.svelte";

interface Props {
  /** The field. */
  field: FormField;
  /** Values by key (bound). */
  values: Record<string, unknown>;
  /** Uploads the files of file fields. */
  uploads: FormUploads;
  /** Field errors by key (bound: picking a file clears the error of its field). */
  errors: Record<string, string>;
  /** Prefilled values that did not fit their field, by key: shown as "Recognized: …". */
  hints: Record<string, string>;
  /** Disable the inputs. */
  disabled: boolean;
  /** Options from the layout's field block (rows of a table). */
  options?: Pick<FieldBlock, "addRows" | "removeRows">;
  /** Whether a rule computes the value: it is shown, not edited. */
  computed?: boolean;
  /** Of a table: what the rules decide for its columns (null: nothing). */
  table?: TableState | null;
}

let {
  field,
  values = $bindable(),
  uploads,
  errors = $bindable(),
  hints,
  disabled,
  options = {},
  computed = false,
  table = null,
}: Props = $props();

const id = $derived(`field-${field.key}`);
const invalid = $derived(field.key in errors);
const described = $derived({
  "aria-invalid": invalid || undefined,
  "aria-describedby":
    [
      field.description && `${id}-help`,
      computed && `${id}-computed`,
      field.key in hints && `${id}-hint`,
      invalid && `${id}-error`,
    ]
      .filter(Boolean)
      .join(" ") || undefined,
});

/** Adds or removes a choice, keeping the order of the options. */
function toggleChoice(value: string | number, checked: boolean) {
  const current = (values[field.key] as (string | number)[]) ?? [];
  const next = checked ? [...current, value] : current.filter((v) => v !== value);
  values[field.key] = field.options.map((o) => o.value).filter((v) => next.includes(v));
}
</script>

<div class="space-y-1">
  {#if field.kind === "multiselect"}
    <fieldset class="space-y-2" {...described} disabled={disabled || computed}>
      <legend class="text-xs font-medium text-muted-foreground">
        {field.label}
        {#if field.required}
          <span class="text-destructive" title={t("form.required")}>*</span>
        {/if}
      </legend>
      {#each field.options as option, i (option.value)}
        {const optionId = $derived(i === 0 ? id : `${id}-${i}`)}
        <div class="flex items-center gap-2">
          <Checkbox
            id={optionId}
            checked={((values[field.key] as unknown[]) ?? []).includes(option.value)}
            onCheckedChange={(checked) => toggleChoice(option.value, checked === true)}
            disabled={disabled || computed}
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
  {:else if field.kind === "table"}
    <!-- min-w-0: a fieldset is as wide as its content by default; the table scrolls instead. -->
    <fieldset
      {id}
      tabindex="-1"
      class="min-w-0 space-y-2 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring"
      {...described}
    >
      <legend class="text-xs font-medium text-muted-foreground">
        {field.label}
        {#if field.required}
          <span class="text-destructive" title={t("form.required")}>*</span>
        {/if}
      </legend>
      <TableField
        {field}
        bind:values
        bind:errors
        {hints}
        {disabled}
        addRows={options.addRows !== false}
        removeRows={options.removeRows !== false}
        rules={table}
      />
    </fieldset>
  {:else if field.kind === "boolean"}
    <div class="flex items-center gap-2">
      <Checkbox {id} bind:checked={values[field.key] as boolean} disabled={disabled || computed} {...described} />
      <label class="text-sm" for={id}>{field.label}</label>
    </div>
  {:else}
    <label class="text-xs font-medium text-muted-foreground" for={id}>
      {field.label}
      {#if field.required}
        <span class="text-destructive" title={t("form.required")}>*</span>
      {/if}
    </label>
    <FieldControl {id} {field} bind:value={values[field.key]} {invalid} {disabled} {described} readonly={computed} />
  {/if}
  {#if field.description}
    <p id="{id}-help" class="text-xs text-muted-foreground">{field.description}</p>
  {/if}
  {#if computed}
    <p id="{id}-computed" class="text-xs text-muted-foreground">{t("form.computed")}</p>
  {/if}
  {#if field.key in hints}
    <p id="{id}-hint" class="warning-box px-2 py-1 text-xs">{t("form.recognized", { value: hints[field.key]! })}</p>
  {/if}
  {#if errors[field.key]}
    <p id="{id}-error" class="text-xs text-destructive" role="alert">{errors[field.key]}</p>
  {/if}
</div>
