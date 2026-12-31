<!--
  A table field: rows to edit, one input per cell. A table on wide screens, one
  card per row on phones. Hidden columns are not shown, their cells stay in the
  rows. Read-only and computed ones are plain text, which wraps. Each cell shows its own error and its "Recognized: …"
  hint (keyed by the cell's path, see `errorCell`).
-->
<script lang="ts">
import { Button } from "@palim/ui";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { tick, untrack } from "svelte";
import {
  columnFields,
  type FormField,
  isHiddenColumn,
  isLockedColumn,
  MAX_TABLE_ROWS,
  pointer,
  type TableState,
} from "$shared/forms";
import { t } from "../i18n.svelte";
import { displayValue } from "./answer";
import FieldControl from "./FieldControl.svelte";
import { collectData, newRow } from "./values";

interface Props {
  /** The table field. */
  field: FormField;
  /** Values by key (bound); the table's value is its list of rows. */
  values: Record<string, unknown>;
  /** Errors by field key and by cell path (bound: removing a row clears the cell errors). */
  errors: Record<string, string>;
  /** Hints by field key and by cell path. */
  hints: Record<string, string>;
  /** Disable all inputs. */
  disabled: boolean;
  /** Whether rows can be added. */
  addRows: boolean;
  /** Whether rows can be removed. */
  removeRows: boolean;
  /** What the form's rules decide for the columns (null: nothing). */
  rules?: TableState | null;
}

let {
  field,
  values = $bindable(),
  errors = $bindable(),
  hints,
  disabled,
  addRows,
  removeRows,
  rules = null,
}: Props = $props();

/** Whether a cell is required: by its column, or by a rule for its row. */
const cellRequired = (row: number, column: FormField) =>
  column.required || (rules?.required[row]?.has(column.key) ?? false);

/** The columns shown. */
const columns = $derived(columnFields(field).filter((c) => !isHiddenColumn(c)));
const isReadOnly = (column: FormField) => isLockedColumn(column) || (rules?.computed.has(column.key) ?? false);
const rows = $derived((Array.isArray(values[field.key]) ? values[field.key] : []) as Record<string, unknown>[]);
const maxRows = $derived(
  Math.min(typeof field.schema.maxItems === "number" ? field.schema.maxItems : MAX_TABLE_ROWS, MAX_TABLE_ROWS),
);
const base = $derived(`field-${field.key}`);

/** The path of a cell, the key of its error and hint. */
const cellPath = (row: number, column: string) => `${pointer(field.key)}${pointer(row)}${pointer(column)}`;
const cellId = (row: number, column: string) => `${base}-${row}-${column}`;

// The hints belong to the rows they were recognized in, so they move along when a row is removed.
let rowHints = $state(
  untrack(() =>
    rows.map((_, r) =>
      Object.fromEntries(
        columns.filter((c) => cellPath(r, c.key) in hints).map((c) => [c.key, hints[cellPath(r, c.key)]!]),
      ),
    ),
  ),
);

/** Drops the cell errors of this table: after a row is added or removed, they would point at the wrong rows. */
function clearCellErrors() {
  const prefix = `${pointer(field.key)}/`;
  errors = Object.fromEntries(Object.entries(errors).filter(([key]) => !key.startsWith(prefix)));
}

async function add() {
  values[field.key] = [...rows, newRow(field)];
  rowHints = [...rowHints, {}];
  await tick();
  const first = columns.find((c) => !isReadOnly(c));
  if (first) document.getElementById(cellId(rows.length - 1, first.key))?.focus();
}

async function remove(index: number) {
  values[field.key] = rows.filter((_, r) => r !== index);
  rowHints = rowHints.filter((_, r) => r !== index);
  clearCellErrors();
  await tick();
  // Keep the focus in the table: on the next row's remove button, else on "Add row".
  const next = document.getElementById(`${base}-remove-${Math.min(index, rows.length - 1)}`);
  (next ?? document.getElementById(`${base}-add`))?.focus();
}

/** The text of a cell that cannot be edited ("–" when empty). */
const cellText = (row: Record<string, unknown>, column: FormField) =>
  displayValue(column, collectData([column], row)[column.key]) || "–";

/** ARIA attributes of a cell input. */
function described(row: number, column: string) {
  const path = cellPath(row, column);
  const id = cellId(row, column);
  return {
    "aria-invalid": path in errors || undefined,
    "aria-describedby":
      [rowHints[row]?.[column] !== undefined && `${id}-hint`, path in errors && `${id}-error`]
        .filter(Boolean)
        .join(" ") || undefined,
  };
}
</script>

<div class="space-y-2">
  {#if rows.length === 0}
    <p class="text-sm text-muted-foreground">{t("form.table.empty")}</p>
  {:else}
    <div class="sm:overflow-x-auto sm:rounded-md sm:border">
      <table class="block w-full text-sm sm:table">
        <thead class="hidden bg-muted/30 sm:table-header-group">
          <tr>
            {#each columns as column (column.key)}
              <th scope="col" class="px-2 py-1.5 text-left text-xs font-medium whitespace-nowrap text-muted-foreground">
                {column.label}
                {#if column.required}
                  <span class="text-destructive" title={t("form.required")}>*</span>
                {/if}
              </th>
            {/each}
            {#if removeRows}
              <th scope="col" class="w-0 px-2 py-1.5"><span class="sr-only">{t("form.table.actions")}</span></th>
            {/if}
          </tr>
        </thead>
        <tbody class="block space-y-3 sm:table-row-group sm:space-y-0">
          {#each rows as row, r (r)}
            <tr
              class="block space-y-2 rounded-md border p-3 sm:table-row sm:space-y-0 sm:rounded-none sm:border-0 sm:border-t sm:p-0"
              aria-label={t("form.table.row", { n: r + 1 })}
            >
              {#each columns as column (column.key)}
                {const id = $derived(cellId(r, column.key))}
                {const error = $derived(errors[cellPath(r, column.key)])}
                {const hint = $derived(rowHints[r]?.[column.key])}
                {const readOnly = $derived(isReadOnly(column))}
                {const required = $derived(cellRequired(r, column))}
                <td class="block align-top sm:table-cell sm:min-w-32 sm:px-1.5 sm:py-1.5">
                  <div
                    class="space-y-1 {column.kind === "boolean" && !readOnly
                      ? "flex items-center gap-2 space-y-0 sm:min-h-9"
                      : ""}"
                  >
                    {#if readOnly}
                      <span class="block text-xs font-medium text-muted-foreground sm:hidden">{column.label}</span>
                      <!-- Focusable by script: a refused computed value is an error of this cell. -->
                      <p
                        {id}
                        tabindex="-1"
                        class="text-sm break-words whitespace-pre-wrap sm:px-0.5 sm:py-2"
                        aria-describedby={described(r, column.key)["aria-describedby"]}
                      >
                        {cellText(row, column)}
                      </p>
                    {:else}
                      <label
                        class="text-xs font-medium text-muted-foreground sm:sr-only {column.kind === "boolean"
                          ? "order-2"
                          : "block"}"
                        for={id}
                      >
                        {column.label}
                        {#if required}
                          <span class="text-destructive" title={t("form.required")}>*</span>
                        {/if}
                      </label>
                      <FieldControl
                        {id}
                        field={column}
                        bind:value={row[column.key]}
                        invalid={error !== undefined}
                        {disabled}
                        described={described(r, column.key)}
                      />
                    {/if}
                  </div>
                  {#if hint !== undefined}
                    <p id="{id}-hint" class="warning-box mt-1 px-2 py-1 text-xs">
                      {t("form.recognized", { value: hint })}
                    </p>
                  {/if}
                  {#if error}
                    <p id="{id}-error" class="mt-1 text-xs text-destructive">{error}</p>
                  {/if}
                </td>
              {/each}
              {#if removeRows}
                <td class="block text-right sm:table-cell sm:w-0 sm:px-1.5 sm:py-1.5 sm:align-top">
                  <Button
                    id="{base}-remove-{r}"
                    variant="ghost"
                    size="sm"
                    class="text-muted-foreground hover:text-destructive"
                    aria-label={t("form.table.removeRow", { n: r + 1 })}
                    title={t("form.table.removeRow", { n: r + 1 })}
                    {disabled}
                    onclick={() => remove(r)}
                  >
                    <TrashIcon size={16} aria-hidden="true" />
                    <span class="sm:hidden">{t("form.table.remove")}</span>
                  </Button>
                </td>
              {/if}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
  {#if addRows}
    <Button id="{base}-add" variant="outline" size="sm" disabled={disabled || rows.length >= maxRows} onclick={add}>
      <PlusIcon size={14} aria-hidden="true" />
      {t("form.table.addRow")}
    </Button>
  {/if}
</div>
