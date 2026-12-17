/**
 * Chat card type of the Data Tables extension: `datatables:table`. The card
 * previews a table (columns, row count, first rows) and links to its page
 * (`ui/TableCard.svelte`; see ARCHITECTURE.md, "Chat cards"). With `--data`
 * it shows a view of the table instead: only the rows that match `filters`,
 * in the order of `sort`, under an optional `title`. The view is evaluated
 * live, so it never goes stale like a copied table would.
 *
 * @module
 */

import type { ExtensionContext } from "@ext/types";
import { type Static, Type } from "@sinclair/typebox";
import { DataTableError } from "./errors";
import { FilterSchema, SortSchema } from "./routes";
import type { DataTableStore } from "./store";
import type { Filter, Sort } from "./types";

/** Columns named in a summary at most. */
const SUMMARY_COLUMNS = 8;

/** Filters a card view combines at most. */
const MAX_VIEW_FILTERS = 20;

/** The card's `--data`: a filtered, sorted view of the table. */
export const TableViewSchema = Type.Object(
  {
    filters: Type.Optional(Type.Array(FilterSchema, { maxItems: MAX_VIEW_FILTERS })),
    sort: Type.Optional(SortSchema),
    title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
  },
  { additionalProperties: false },
);

/** A table view, as the card's `data` holds it. */
export type TableView = Static<typeof TableViewSchema>;

/**
 * Describes a filter condition in one line, as the agent wrote it.
 *
 * @param filter - The condition
 * @returns E.g. `aktiv eq true`
 */
function describeFilter(filter: Filter): string {
  if (filter.value === undefined) return `${filter.column} ${filter.op}`;
  const value = typeof filter.value === "string" ? filter.value : JSON.stringify(filter.value);
  return `${filter.column} ${filter.op} ${value}`;
}

/**
 * Reads the view from a card's data. The data was checked against
 * {@link TableViewSchema} by `present`.
 *
 * @param data - The entry's data
 * @returns Filters and sort, empty when absent
 */
function viewOf(data: Record<string, unknown> | undefined): { filters: Filter[]; sort?: Sort } {
  const view = (data ?? {}) as TableView;
  return { filters: view.filters ?? [], ...(view.sort ? { sort: view.sort } : {}) };
}

/**
 * Describes a table, or a view of it, in one line for the agent and the
 * card's fallback.
 *
 * @param store - The table store
 * @param name - Table name
 * @param data - The card's view (filters, sort, title), if any
 * @returns The summary
 */
export function summarizeTable(store: DataTableStore, name: string, data?: Record<string, unknown>): string {
  const table = store.getTable(name);
  if (!table) return `Data table ${name}`;
  const { filters, sort } = viewOf(data);
  const rows = store.rowCount(name);
  const keys = table.columns.map((c) => c.key);
  const shown = keys.slice(0, SUMMARY_COLUMNS).join(", ");
  const more = keys.length > SUMMARY_COLUMNS ? `, +${keys.length - SUMMARY_COLUMNS} more` : "";
  const columns = `columns: ${shown || "none"}${more}`;
  const title = typeof data?.title === "string" ? `"${data.title}" from ` : "";
  const head = `${title}Data table "${table.label}" (${name})`;
  const order = sort ? `; sorted by ${sort.column}${sort.desc ? " descending" : ""}` : "";
  if (filters.length === 0) return `${head}: ${rows} row${rows === 1 ? "" : "s"}${order}; ${columns}`;
  let matching: string;
  try {
    matching = String(store.queryRows(name, { filters, limit: 1 }).total);
  } catch {
    matching = "?";
  }
  const where = filters.map(describeFilter).join(" and ");
  return `${head} where ${where}: ${matching} of ${rows} row${rows === 1 ? "" : "s"}${order}; ${columns}`;
}

/**
 * Checks a card call: the table exists, and the view's filters and sort name
 * its columns with values of their types.
 *
 * @param store - The table store
 * @param ref - Table name
 * @param data - The card's view, if any
 * @returns A message for the agent, or `undefined` when the call is fine
 */
function validateCard(
  store: DataTableStore,
  ref: string,
  data: Record<string, unknown> | undefined,
): string | undefined {
  if (!store.getTable(ref)) return `no data table "${ref}" (see \`datatable list\` for the tables)`;
  const { filters, sort } = viewOf(data);
  if (filters.length === 0 && !sort) return undefined;
  try {
    store.queryRows(ref, { filters, ...(sort ? { sort } : {}), limit: 1 });
    return undefined;
  } catch (err) {
    if (err instanceof DataTableError) return `invalid --data: ${err.message} (see \`datatable schema ${ref}\`)`;
    throw err;
  }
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
    description:
      "A data table: its columns, row count and first rows, with a link to the table page. " +
      `For a subset, pass a live view instead of copying rows: --data '{"filters":[{"column":"<key>","op":"eq","value":<v>}],` +
      `"sort":{"column":"<key>","desc":true},"title":"<heading>"}' (all optional; same filters as \`datatable query --where\`).`,
    refHint: "<table-name>",
    dataSchema: TableViewSchema,
    validate: (ref, data) => validateCard(store, ref, data),
    summarize: (ref, data) => summarizeTable(store, ref, data),
  });
}
