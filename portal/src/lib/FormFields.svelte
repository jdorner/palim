<!-- Renders form fields from a JSON Schema (common subset; see lib/form.ts). Used by task answers and workflow launchers. -->
<script lang="ts">
import { Checkbox } from "$lib/components/ui/checkbox";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { Textarea } from "$lib/components/ui/textarea";
import type { FormField } from "./form";
import { t } from "./i18n.svelte";

interface Props {
  /** The form fields. */
  fields: FormField[];
  /** Values by key (bound). */
  values: Record<string, unknown>;
  /** Field errors by key. */
  errors?: Record<string, string>;
  /** Disable all inputs. */
  disabled?: boolean;
}

let { fields, values = $bindable(), errors = {}, disabled = false }: Props = $props();
</script>

<div class="space-y-4">
  {#each fields as field (field.key)}
    {@const id = `field-${field.key}`}
    <div class="space-y-1">
      {#if field.kind === "boolean"}
        <div class="flex items-center gap-2">
          <Checkbox {id} bind:checked={values[field.key] as boolean} {disabled} />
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
          <Textarea {id} rows={4} bind:value={values[field.key]} {disabled} size="lg" />
        {:else if field.kind === "select"}
          <NativeSelect {id} bind:value={values[field.key]} {disabled} size="lg">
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
            size="lg"
          />
        {:else if field.kind === "date"}
          <Input {id} type="date" bind:value={values[field.key]} {disabled} size="lg" />
        {:else if field.kind === "text"}
          <Input {id} type="text" bind:value={values[field.key]} {disabled} size="lg" />
        {:else}
          <p class="text-xs text-muted-foreground">{t("form.unsupportedField")}</p>
        {/if}
      {/if}
      {#if field.description}
        <p class="text-xs text-muted-foreground">{field.description}</p>
      {/if}
      {#if errors[field.key]}
        <p class="text-xs text-destructive" role="alert">{errors[field.key]}</p>
      {/if}
    </div>
  {/each}
</div>
