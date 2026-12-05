<!--
  Dropdown for a schema field that names a connection (`connection:
  { capabilities }` annotation). Offers the fitting connections the server put
  into `availableItems`; keeps a stored name that no longer fits as an option
  marked "not found"; links to the Connections page when none fits.
-->
<script lang="ts">
import type { FieldSize } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";

interface Props {
  /** Element id of the select (for its label). */
  id: string;
  /** The selected connection name, or empty. */
  value: string;
  /** Names of the connections that fit the field. */
  items: string[];
  /** Capabilities the field asks for (shown when none fits). */
  capabilities: string[];
  /** Whether the field must name a connection. */
  required?: boolean;
  /** Renders the select disabled. */
  readonly?: boolean;
  /** Field size: `default` for forms, `sm` for dense panels. */
  size?: FieldSize;
  /** Marks the select as invalid (red border). */
  invalid?: boolean;
  /** Extra classes for the select. */
  class?: string;
  /** Called with the chosen name, or "" for none. */
  onchange: (value: string) => void;
}

let {
  id,
  value,
  items,
  capabilities,
  required = false,
  readonly = false,
  size = "default",
  invalid = false,
  class: className = "",
  onchange,
}: Props = $props();

let missing = $derived(value !== "" && !items.includes(value));
</script>

<NativeSelect
  {id}
  class={className}
  {size}
  {invalid}
  {value}
  disabled={readonly}
  onchange={(e) => onchange(e.currentTarget.value)}
>
  <option value="" disabled={required}>
    {required ? t("schemaForm.connectionSelect") : t("schemaForm.connectionNone")}
  </option>
  {#if missing}
    <option {value}>{t("schemaForm.connectionMissing", { name: value })}</option>
  {/if}
  {#each items as name (name)}
    <option value={name}>{name}</option>
  {/each}
</NativeSelect>
{#if items.length === 0}
  <p class="text-xs text-muted-foreground">
    {t("schemaForm.connectionEmpty", { capabilities: capabilities.join(", ") })}
    <a class="underline" href="#/connections">{t("schemaForm.connectionManage")}</a>
  </p>
{/if}
