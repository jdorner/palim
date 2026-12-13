<!--
  Row editor for an output-schema shorthand: name, type, and a "list" flag per
  property; `object` rows nest their own property list (recursively). Rows are
  mutated in place; `onchange` is called after every edit.
-->
<script lang="ts">
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import { emptyShapeRow, isPlainKey, SHAPE_FIELD_TYPES, type ShapeFieldRow } from "$lib/schema/fieldBuilder";
import ShapeFieldRows from "./ShapeFieldRows.svelte";

interface Props {
  /** The rows of this level (mutated in place). */
  rows: ShapeFieldRow[];
  /** Called after any change. */
  onchange: () => void;
}

let { rows = $bindable(), onchange }: Props = $props();

function remove(index: number) {
  rows = rows.filter((_, i) => i !== index);
  onchange();
}
</script>

{#each rows as row, i (i)}
  <div class="flex flex-col gap-1">
    <div class="flex items-center gap-1">
      <Input
        class="py-1 flex-1 font-mono"
        aria-label={t("fieldBuilder.key")}
        placeholder={t("fieldBuilder.key")}
        autocomplete="off"
        spellcheck="false"
        value={row.key}
        oninput={(e) => {
          row.key = e.currentTarget.value;
          onchange();
        }}
        size="sm"
      />
      <NativeSelect
        class="py-1 w-24"
        aria-label={t("fieldBuilder.type")}
        value={row.type}
        onchange={(e) => {
          row.type = e.currentTarget.value as ShapeFieldRow["type"];
          if (row.type !== "object") row.children = [];
          onchange();
        }}
        size="sm"
      >
        {#each SHAPE_FIELD_TYPES as type (type)}
          <option value={type}>{t(`fieldBuilder.shapeTypes.${type}`)}</option>
        {/each}
      </NativeSelect>
      <label
        class="flex items-center gap-1 text-[11px] text-muted-foreground shrink-0"
        title={t("fieldBuilder.listTitle")}
      >
        <input
          type="checkbox"
          checked={row.array}
          onchange={(e) => {
            row.array = e.currentTarget.checked;
            onchange();
          }}
        >
        {t("fieldBuilder.list")}
      </label>
      <button
        type="button"
        class="shrink-0 rounded p-1 text-muted-foreground hover:text-destructive hover:bg-muted"
        aria-label={t("fieldBuilder.removeField")}
        title={t("fieldBuilder.removeField")}
        onclick={() => remove(i)}
      >
        <TrashIcon size={12} aria-hidden="true" />
      </button>
    </div>
    {#if row.key && !isPlainKey(row.key.trim())}
      <span class="text-[11px] text-muted-foreground px-1">{t("fieldBuilder.keyHint")}</span>
    {/if}
    {#if row.type === "object"}
      <div class="ml-2 pl-2 border-l border-border flex flex-col gap-1">
        <ShapeFieldRows bind:rows={row.children} {onchange} />
        <button
          type="button"
          class="self-start inline-flex h-5 items-center gap-1 rounded-md border border-dashed border-input px-2 text-[11px] text-muted-foreground hover:border-solid hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onclick={() => {
            row.children = [...row.children, emptyShapeRow()];
            onchange();
          }}
        >
          <PlusIcon size={12} aria-hidden="true" />
          {t("fieldBuilder.addChild")}
        </button>
      </div>
    {/if}
  </div>
{/each}
