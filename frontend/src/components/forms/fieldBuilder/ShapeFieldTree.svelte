<!--
  Read-only tree of an output-schema shorthand: one line per property with the
  name on the left and its type as a colored label on the right. Objects with
  properties can be collapsed; a collapsed one shows how many fields it holds.
-->
<script lang="ts">
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import { SvelteSet } from "svelte/reactivity";
import { t } from "$lib/i18n.svelte";
import type { ShapeFieldRow, ShapeFieldType } from "$lib/schema/fieldBuilder";
import ShapeFieldTree from "./ShapeFieldTree.svelte";

interface Props {
  /** The rows of this level. */
  rows: ShapeFieldRow[];
  /** Whether nested objects start expanded. */
  defaultOpen: boolean;
}

let { rows, defaultOpen }: Props = $props();

/** Indices of the rows whose open state differs from `defaultOpen`. */
const toggled = new SvelteSet<number>();

/** Label colors per type (text and a faint background, readable in both themes). */
const TYPE_CLASSES: Record<ShapeFieldType, string> = {
  string: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
  number: "bg-violet-500/10 text-violet-700 dark:text-violet-300",
  boolean: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  date: "bg-rose-500/10 text-rose-700 dark:text-rose-300",
  object: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  any: "bg-muted text-muted-foreground",
};

/**
 * Whether a row is expanded.
 *
 * @param index - Row index on this level
 * @returns True when its children are shown
 */
function isOpen(index: number): boolean {
  return toggled.has(index) ? !defaultOpen : defaultOpen;
}

/**
 * Flips a row between expanded and collapsed.
 *
 * @param index - Row index on this level
 */
function toggle(index: number): void {
  if (toggled.has(index)) toggled.delete(index);
  else toggled.add(index);
}
</script>

<ul class="flex flex-col">
  {#each rows as row, i (i)}
    {const nested = $derived(row.children.length > 0)}
    {const open = $derived(nested && isOpen(i))}
    <li class="text-xs">
      <div class="flex min-h-6 items-center gap-1">
        {#if nested}
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-left hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={open}
            onclick={() => toggle(i)}
          >
            <CaretRightIcon
              size={10}
              aria-hidden="true"
              class="shrink-0 text-muted-foreground transition-transform {open ? "rotate-90" : ""}"
            />
            <span class="truncate font-mono">{row.key}</span>
            {#if !open}
              <span class="shrink-0 text-muted-foreground"
                >· {t("fieldBuilder.fieldCount", { count: row.children.length })}</span
              >
            {/if}
          </button>
        {:else}
          <span class="w-2.5 shrink-0" aria-hidden="true"></span>
          <span class="min-w-0 flex-1 truncate font-mono">{row.key}</span>
        {/if}
        <span class="shrink-0 rounded px-1.5 py-px text-[11px] font-medium {TYPE_CLASSES[row.type]}"
          >{row.array ? t(`fieldBuilder.shapeListTypes.${row.type}`) : t(`fieldBuilder.shapeTypes.${row.type}`)}</span
        >
      </div>
      {#if open}
        <div class="ml-1 border-l border-border pl-2.5"><ShapeFieldTree rows={row.children} {defaultOpen} /></div>
      {/if}
    </li>
  {/each}
</ul>
