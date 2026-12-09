<script lang="ts">
/**
 * Chat card body of `datatables:table`: the table's label, row and column
 * count, and its first rows. Reloads when the table changes and shows the
 * card as gone when the table is deleted. The host draws the frame with the
 * link to the table page.
 */
import type { PalimCard, PalimHost, PresentEntry } from "@ext/ui";
import { LoadingIndicator, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@palim/ui";
import { onMount } from "svelte";
import { type ColumnDef, type RowRecord, TABLE_CHANGED_EVENT, type TableChangedEvent, type TableDef } from "../types";
import { ApiError, displayValue, errorText, request } from "./api";

let { palim, entry, card }: { palim: PalimHost; entry: PresentEntry; card: PalimCard } = $props();
const i18n = $derived(palim.i18n);

/** Rows and columns the preview shows at most. */
const PREVIEW_ROWS = 5;
const PREVIEW_COLUMNS = 6;

let table = $state<(TableDef & { rowCount: number }) | null>(null);
let rows = $state<RowRecord[]>([]);
let loading = $state(true);
let loadError = $state<string | null>(null);

const base = $derived(`/tables/${encodeURIComponent(entry.ref)}`);
const columns = $derived(table?.columns.slice(0, PREVIEW_COLUMNS) ?? []);
const hiddenColumns = $derived(Math.max(0, (table?.columns.length ?? 0) - PREVIEW_COLUMNS));

async function load() {
  try {
    const [def, page] = await Promise.all([
      request<{ table: TableDef & { rowCount: number } }>(palim, base),
      request<{ rows: RowRecord[] }>(palim, `${base}/rows?limit=${PREVIEW_ROWS}`),
    ]);
    table = def.table;
    rows = page.rows;
    loadError = null;
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) card.gone();
    else loadError = errorText(err);
  } finally {
    loading = false;
  }
}

onMount(() => {
  load();
  return palim.onEvent((event, data) => {
    if (event !== TABLE_CHANGED_EVENT) return;
    const change = data as TableChangedEvent;
    if (change.table !== entry.ref) return;
    if (change.deleted) card.gone();
    else load();
  });
});
</script>

{#snippet cellValue(row: RowRecord, col: ColumnDef)}
  {#if row[col.key] === null || row[col.key] === undefined}
    <span class="text-muted-foreground/50">-</span>
  {:else}
    {@const text = displayValue(col, row[col.key], $i18n.format)}
    <span class="block max-w-48 truncate" title={text}>{text}</span>
  {/if}
{/snippet}

{#if loading}
  <LoadingIndicator />
{:else if loadError}
  <p class="text-destructive">{loadError}</p>
{:else if table}
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-baseline gap-x-2">
      <span class="font-medium">{table.label}</span>
      <span class="text-xs text-muted-foreground">
        {$i18n.t("card.rows", { count: table.rowCount })} · {$i18n.t("card.columns", { count: table.columns.length })}
      </span>
    </div>
    {#if table.description}
      <p class="text-xs text-muted-foreground">{table.description}</p>
    {/if}
    {#if rows.length === 0}
      <p class="text-muted-foreground">{$i18n.t("card.empty")}</p>
    {:else}
      <div class="rounded-md border">
        <Table class="whitespace-nowrap text-xs">
          <TableHeader class="bg-muted">
            <TableRow class="hover:bg-transparent">
              {#each columns as col (col.key)}
                <TableHead class="h-8 px-2">{col.label}</TableHead>
              {/each}
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each rows as row (row._id)}
              <TableRow>
                {#each columns as col (col.key)}
                  <TableCell class="px-2 py-1">{@render cellValue(row, col)}</TableCell>
                {/each}
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      </div>
      {#if table.rowCount > rows.length || hiddenColumns > 0}
        <p class="text-xs text-muted-foreground">
          {#if table.rowCount > rows.length}
            {$i18n.t("card.moreRows", { count: table.rowCount - rows.length })}
          {/if}
          {#if hiddenColumns > 0}
            {$i18n.t("card.moreColumns", { count: hiddenColumns })}
          {/if}
        </p>
      {/if}
    {/if}
  </div>
{/if}
