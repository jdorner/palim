<!--
  The input of a field with a single value (text, number, date, choice, yes/no),
  without label or messages. Used for fields and for the cells of a table.
-->
<script lang="ts">
import { Checkbox } from "$lib/components/ui/checkbox";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { Textarea } from "$lib/components/ui/textarea";
import type { FormField } from "$shared/forms";
import { t } from "../i18n.svelte";

interface Props {
  /** The element id (for the label). */
  id: string;
  /** The field. */
  field: FormField;
  /** The input value (bound). */
  value: unknown;
  /** Whether the value was refused. */
  invalid: boolean;
  /** Disable the input. */
  disabled: boolean;
  /** ARIA attributes linking help, hint and error. */
  described?: Record<string, unknown>;
  /** Field size: `lg` for forms, `default` for table cells. */
  size?: "default" | "lg";
  /** Accessible name when there is no visible label for `id`. */
  label?: string;
  /** Show the value without letting it be changed (a computed value). Choices and yes/no are disabled instead. */
  readonly?: boolean;
}

let {
  id,
  field,
  value = $bindable(),
  invalid,
  disabled,
  described = {},
  size = "lg",
  label,
  readonly = false,
}: Props = $props();

const aria = $derived({ ...described, ...(label ? { "aria-label": label } : {}) });
</script>

{#if field.kind === "boolean"}
  <Checkbox {id} bind:checked={value as boolean} disabled={disabled || readonly} {...aria} />
{:else if field.kind === "textarea"}
  <Textarea
    {id}
    rows={size === "lg" ? 4 : 2}
    bind:value
    {disabled}
    {readonly}
    class={readonly ? "bg-muted/50 text-muted-foreground" : undefined}
    {invalid}
    {...aria}
    {size}
  />
{:else if field.kind === "select"}
  <NativeSelect {id} bind:value disabled={disabled || readonly} {invalid} {...aria} {size}>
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
    bind:value
    {disabled}
    {readonly}
    class={readonly ? "bg-muted/50 text-muted-foreground" : undefined}
    {invalid}
    {...aria}
    {size}
  />
{:else if field.kind === "date"}
  <Input
    {id}
    type="date"
    bind:value
    {disabled}
    {readonly}
    class={readonly ? "bg-muted/50 text-muted-foreground" : undefined}
    {invalid}
    {...aria}
    {size}
  />
{:else if field.kind === "datetime"}
  <Input
    {id}
    type="datetime-local"
    bind:value
    {disabled}
    {readonly}
    class={readonly ? "bg-muted/50 text-muted-foreground" : undefined}
    {invalid}
    {...aria}
    {size}
  />
{:else if field.kind === "text" || field.kind === "email" || field.kind === "url"}
  <Input
    {id}
    type={field.kind}
    bind:value
    {disabled}
    {readonly}
    class={readonly ? "bg-muted/50 text-muted-foreground" : undefined}
    {invalid}
    {...aria}
    {size}
  />
{:else}
  <p class="text-xs text-muted-foreground">{t("form.unsupportedField")}</p>
{/if}
