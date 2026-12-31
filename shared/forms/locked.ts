/**
 * Table columns the person cannot change: `readOnly: true` (shown, not
 * editable) and `hidden: true` (not shown, but part of every row).
 *
 * Their cells come from the prefilled rows (`initial`), and an answer cannot
 * change them: every submitted row must have the locked cells of a prefilled
 * row, each of which counts once, or be a new row, whose locked cells hold the
 * column defaults. Rows are recognized by their locked cells alone, so they may
 * be removed and reordered. Hidden is not secret: the client gets the values.
 *
 * @module
 */

import { columnFields, isRecord } from "./fields";
import type { FormField } from "./types";

/**
 * Whether a column is not shown.
 *
 * @param column - The column
 * @returns True with `hidden: true`
 */
export function isHiddenColumn(column: Pick<FormField, "schema">): boolean {
  return column.schema.hidden === true;
}

/**
 * Whether the person cannot change a column's cells.
 *
 * @param column - The column
 * @returns True with `readOnly: true` or `hidden: true`
 */
export function isLockedColumn(column: Pick<FormField, "schema">): boolean {
  return column.schema.readOnly === true || isHiddenColumn(column);
}

/** The cells of some columns that have a value. */
function pickCells(columns: FormField[], row: Record<string, unknown>): Record<string, unknown> {
  const cells: Record<string, unknown> = {};
  for (const { key } of columns) {
    const value = Object.hasOwn(row, key) ? row[key] : undefined;
    if (value !== undefined && value !== null && value !== "") cells[key] = value;
  }
  return cells;
}

/**
 * What rows are compared by. Inputs cannot tell an unanswered yes/no field and a "no" apart, and
 * they hold a date with time to the minute in the local zone.
 */
function rowId(columns: FormField[], cells: Record<string, unknown>): string {
  return JSON.stringify(
    columns.map(({ key, kind }) => {
      const value = cells[key];
      if (kind === "boolean") return value ?? false;
      if (kind === "datetime" && typeof value === "string") {
        const time = Date.parse(value);
        return Number.isNaN(time) ? value : Math.floor(time / 60_000);
      }
      return value ?? null;
    }),
  );
}

/**
 * Finds the locked cells each row of a table must have.
 *
 * @param field - The table field
 * @param rows - The submitted rows
 * @param prefilled - The prefilled rows (`prefill(form).values`), if any
 * @param addRows - Whether new rows are allowed
 * @returns Per row its locked cells (empty ones are absent), or null for a row
 *   whose locked cells were changed or that may not be added. Null altogether
 *   when the table has no locked columns
 */
export function lockedCells(
  field: FormField,
  rows: unknown[],
  prefilled: unknown,
  addRows = true,
): (Record<string, unknown> | null)[] | null {
  const columns = columnFields(field).filter(isLockedColumn);
  if (columns.length === 0) return null;

  const open = new Map<string, Record<string, unknown>[]>();
  for (const row of Array.isArray(prefilled) ? prefilled.filter(isRecord) : []) {
    const cells = pickCells(columns, row);
    const id = rowId(columns, cells);
    open.set(id, [...(open.get(id) ?? []), cells]);
  }
  const added = pickCells(columns, Object.fromEntries(columns.map((c) => [c.key, c.schema.default])));
  const addedId = rowId(columns, added);

  return rows.map((row) => {
    if (!isRecord(row)) return null;
    const id = rowId(columns, pickCells(columns, row));
    return open.get(id)?.shift() ?? (addRows && id === addedId ? added : null);
  });
}
