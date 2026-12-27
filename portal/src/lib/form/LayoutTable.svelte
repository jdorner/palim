<!-- A `table` block of a form layout, or the rows of an answered table field: rows to read, not to edit. -->
<script lang="ts">
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@palim/ui";
import { type TableBlock, tableColumns, tableRows } from "$shared/forms";
import { i18n, t } from "../i18n.svelte";

interface Props {
  /** The block. */
  block: TableBlock;
  /** Formats a cell (default: numbers in the user's format, yes/no, lists and objects as JSON). */
  format?: (column: string, value: unknown) => string;
}

let { block, format }: Props = $props();

const columns = $derived(tableColumns(block));
const rows = $derived(tableRows(block));

/** A cell value as text: numbers in the user's format, yes/no, lists and objects as JSON. */
function cell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return i18n.current.format.number(value, { maximumFractionDigits: 20 });
  if (typeof value === "boolean") return t(value ? "tasks.yes" : "tasks.no");
  return typeof value === "string" ? value : JSON.stringify(value);
}
</script>

<section class="space-y-2">
  {#if block.title}
    <h4 class="text-xs font-medium text-muted-foreground">{block.title}</h4>
  {/if}
  {#if rows.length === 0 || columns.length === 0}
    <p class="text-sm text-muted-foreground">{t("form.view.empty")}</p>
  {:else}
    <div class="max-h-96 overflow-auto rounded-md border">
      <Table>
        <TableHeader class="bg-muted/30">
          <TableRow>
            {#each columns as column (column.key)}
              <TableHead class="whitespace-nowrap">{column.title}</TableHead>
            {/each}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each rows as row, r (r)}
            <TableRow>
              {#each columns as column (column.key)}
                {const text = $derived(format ? format(column.key, row[column.key]) : cell(row[column.key]))}
                <TableCell
                  class="max-w-xs truncate {typeof row[column.key] === "number" ? "text-right tabular-nums" : ""}"
                  title={text}
                >
                  {text}
                </TableCell>
              {/each}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</section>
