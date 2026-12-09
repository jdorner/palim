/**
 * Chat card type of the Data Tables extension: `datatables:table`. The card
 * previews a table (columns, row count, first rows) and links to its page
 * (`ui/TableCard.svelte`; see ARCHITECTURE.md, "Chat cards").
 *
 * @module
 */

import type { ExtensionContext } from "@ext/types";
import type { DataTableStore } from "./store";

/** Columns named in a summary at most. */
const SUMMARY_COLUMNS = 8;

/**
 * Describes a table in one line for the agent and the card's fallback.
 *
 * @param store - The table store
 * @param name - Table name
 * @returns The summary
 */
export function summarizeTable(store: DataTableStore, name: string): string {
  const table = store.getTable(name);
  if (!table) return `Data table ${name}`;
  const rows = store.rowCount(name);
  const keys = table.columns.map((c) => c.key);
  const shown = keys.slice(0, SUMMARY_COLUMNS).join(", ");
  const more = keys.length > SUMMARY_COLUMNS ? `, +${keys.length - SUMMARY_COLUMNS} more` : "";
  return `Data table "${table.label}" (${name}): ${rows} row${rows === 1 ? "" : "s"}; columns: ${shown || "none"}${more}`;
}

/**
 * Registers the `datatables:table` card type.
 *
 * @param ctx - The extension context
 * @param store - The table store
 * @returns The full card type
 * @throws {Error} If the type is already registered
 */
export function registerTablePresentType(ctx: Pick<ExtensionContext, "present">, store: DataTableStore): string {
  return ctx.present.register("table", {
    description: "A data table: its columns, row count and first rows, with a link to the table page.",
    refHint: "<table-name>",
    validate: (ref) =>
      store.getTable(ref) ? undefined : `no data table "${ref}" (see \`datatable list\` for the tables)`,
    summarize: (ref) => summarizeTable(store, ref),
  });
}
