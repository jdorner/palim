<script lang="ts">
/**
 * Chat card body of `datatables:table`: the table's label, row and column
 * count, and its first rows. With a view in the entry's data (filters, sort,
 * title) it shows only the matching rows in that order, and the frame's link
 * opens the table page with the same view. Reloads when the table changes and
 * shows the card as gone when the table is deleted. The host draws the frame.
 */
import type { PalimCard, PalimHost, PresentEntry } from "@ext/ui";
import { LoadingIndicator, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@palim/ui";
import { onMount } from "svelte";
import {
  type ColumnDef,
  FILTER_OP_LABELS,
  type RowRecord,
  TABLE_CHANGED_EVENT,
  type TableChangedEvent,
  type TableDef,
} from "../types";
import { ApiError, displayValue, errorText, queryParams, request, toTableView } from "./api";

let { palim, entry, card }: { palim: PalimHost; entry: PresentEntry; card: PalimCard } = $props();
const i18n = $derived(palim.i18n);

/** Rows and columns the preview shows at most. */
const PREVIEW_ROWS = 5;
const PREVIEW_COLUMNS = 6;

let table = $state<(TableDef & { rowCount: number }) | null>(null);
let rows = $state<RowRecord[]>([]);
/** Rows the view matches (all rows without filters). */
let total = $state(0);
let loading = $state(true);
let loadError = $state<string | null>(null);

const base = $derived(`/tables/${encodeURIComponent(entry.ref)}`);
const columns = $derived(table?.columns.slice(0, PREVIEW_COLUMNS) ?? []);
const hiddenColumns = $derived(Math.max(0, (table?.columns.length ?? 0) - PREVIEW_COLUMNS));
/** The view the agent passed with `--data`; malformed parts are ignored. */
const view = $derived(toTableView(entry.data?.filters, entry.data?.sort));
const title = $derived(typeof entry.data?.title === "string" ? entry.data.title : "");

const columnLabel = (key: string) =>
  table?.columns.find((c) => c.key === key)?.label ??
  (
    {
      _id: $i18n.t("sysColumns.id"),
      _createdAt: $i18n.t("sysColumns.created"),
      _updatedAt: $i18n.t("sysColumns.updated"),
    } as Record<string, string>
  )[key] ??
  key;

async function load() {
  try {
    const params = queryParams(view.filters, view.sort);
    params.set("limit", String(PREVIEW_ROWS));
    const [def, page] = await Promise.all([
      request<{ table: TableDef & { rowCount: number } }>(palim, base),
      request<{ rows: RowRecord[]; total: number }>(palim, `${base}/rows?${params}`),
    ]);
    table = def.table;
    rows = page.rows;
    total = page.total;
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
    {const text = $derived(displayValue(col, row[col.key], $i18n.format))}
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
      <span class="font-medium">{title || table.label}</span>
      <span class="text-xs text-muted-foreground">
        {#if view.filters.length > 0}
          {$i18n.t("card.matchingRows", { count: total, total: table.rowCount })}
        {:else}
          {$i18n.t("card.rows", { count: table.rowCount })}
        {/if}
        · {$i18n.t("card.columns", { count: table.columns.length })}
      </span>
    </div>
    {#if title}
      <p class="text-xs text-muted-foreground">{$i18n.t("card.viewOf", { table: table.label })}</p>
    {:else if table.description}
      <p class="text-xs text-muted-foreground">{table.description}</p>
    {/if}
    {#if view.filters.length > 0 || view.sort}
      <div class="flex flex-wrap gap-1.5">
        {#each view.filters as f, i (i)}
          <span
            class="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs"
          >
            <span class="font-medium">{columnLabel(f.column)}</span>
            <span class="text-muted-foreground"
              >{$i18n.t(`filterOps.${f.op}`, { default: FILTER_OP_LABELS[f.op] })}</span
            >
            {#if f.value !== undefined}
              <span>{String(f.value)}</span>
            {/if}
          </span>
        {/each}
        {#if view.sort}
          <span
            class="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-xs"
          >
            {$i18n.t(view.sort.desc ? "card.sortedDesc" : "card.sortedAsc", { column: columnLabel(view.sort.column) })}
          </span>
        {/if}
      </div>
    {/if}
    {#if rows.length === 0}
      <p class="text-muted-foreground">
        {view.filters.length > 0 && table.rowCount > 0 ? $i18n.t("card.noMatches") : $i18n.t("card.empty")}
      </p>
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
      {#if total > rows.length || hiddenColumns > 0}
        <p class="text-xs text-muted-foreground">
          {#if total > rows.length}
            {$i18n.t("card.moreRows", { count: total - rows.length })}
          {/if}
          {#if hiddenColumns > 0}
            {$i18n.t("card.moreColumns", { count: hiddenColumns })}
          {/if}
        </p>
      {/if}
    {/if}
  </div>
{/if}
