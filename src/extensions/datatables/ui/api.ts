/**
 * Small API helpers for the Data Tables pages.
 *
 * Unlike `palim.json`, errors keep the server's `details` (row errors), which
 * the schema editor and import dialog display.
 */

import type { Formatters, PalimHost } from "@ext/ui";
import { type ColumnDef, FILTER_OPS, type Filter, type FilterOp, type RowError } from "../types";

/** Base app route of the Data Tables page. */
export const PAGE_ROUTE = "/ext-page/datatables/tables";

/** An API error with optional row-level details. */
export class ApiError extends Error {
  readonly status: number;
  readonly rows: RowError[];
  readonly count: number;

  constructor(status: number, message: string, details?: { rows?: RowError[]; count?: number }) {
    super(message);
    this.status = status;
    this.rows = details?.rows ?? [];
    this.count = details?.count ?? this.rows.length;
  }
}

/**
 * Performs a request and parses the JSON response.
 *
 * @param palim - Host API
 * @param path - Extension-relative path
 * @param init - Method and body (objects are JSON-encoded, FormData is sent as is)
 * @returns The parsed body
 * @throws {ApiError} On non-2xx responses
 */
export async function request<T>(
  palim: PalimHost,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const isForm = init.body instanceof FormData;
  const res = await palim.fetch(path, {
    method: init.method ?? "GET",
    headers: init.body !== undefined && !isForm ? { "content-type": "application/json" } : undefined,
    body: init.body === undefined ? undefined : isForm ? (init.body as FormData) : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // non-JSON body
  }
  if (!res.ok) {
    throw new ApiError(res.status, String(data.error ?? `HTTP ${res.status}`), data.details as never);
  }
  return data as T;
}

/**
 * Builds the `filter`/`sort` query string for row queries and exports.
 *
 * @param filters - Active filters
 * @param sort - Active sort
 * @returns URL search params
 */
export function queryParams(filters: Filter[], sort?: { column: string; desc: boolean }): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.length > 0) params.set("filter", JSON.stringify(filters));
  if (sort) {
    params.set("sort", sort.column);
    if (sort.desc) params.set("desc", "true");
  }
  return params;
}

/** A view of a table: filters and sort order. */
export interface TableViewState {
  /** AND-combined filters. */
  filters: Filter[];
  /** Sort order, if any. */
  sort?: { column: string; desc: boolean };
}

/**
 * Parses a JSON query parameter, tolerating anything a hand-edited URL holds.
 *
 * @param raw - The parameter, or `null`
 * @returns The parsed value, or `undefined` when absent or not JSON
 */
function parseJsonParam(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/**
 * Reads a table view from untrusted values (a card's `data`, or the page URL
 * that a card's link carries). Malformed filters and sorts are dropped, so a
 * bad link opens the table unfiltered instead of failing.
 *
 * @param filters - The `filters` value
 * @param sort - The `sort` value
 * @returns The well-formed part of the view
 */
export function toTableView(filters: unknown, sort: unknown): TableViewState {
  const isOp = (op: unknown): op is FilterOp =>
    typeof op === "string" && (FILTER_OPS as readonly string[]).includes(op);
  const view: TableViewState = { filters: [] };
  if (Array.isArray(filters)) {
    for (const f of filters as Array<Record<string, unknown> | null>) {
      if (!f || typeof f !== "object" || typeof f.column !== "string" || !f.column || !isOp(f.op)) continue;
      view.filters.push({ column: f.column, op: f.op, ...(f.value !== undefined ? { value: f.value } : {}) });
    }
  }
  const s = sort as Record<string, unknown> | null | undefined;
  if (s && typeof s === "object" && typeof s.column === "string" && s.column) {
    view.sort = { column: s.column, desc: s.desc === true };
  }
  return view;
}

/**
 * Reads the table view a page URL carries (`?filters=<json>&sort=<json>`, as
 * a `datatables:table` card links it).
 *
 * @param query - The page's query
 * @returns The view
 */
export function tableViewFromQuery(query: URLSearchParams): TableViewState {
  return toTableView(parseJsonParam(query.get("filters")), parseJsonParam(query.get("sort")));
}

/**
 * Error message helper.
 *
 * @param err - Any thrown value
 * @returns A message
 */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Formats a stored value for display.
 *
 * @param column - Column definition
 * @param value - Stored value
 * @param format - Locale-aware formatters (`$i18n.format`); browser defaults when omitted
 * @returns Display text (`""` for empty)
 */
export function displayValue(column: ColumnDef, value: unknown, format?: Formatters): string {
  if (value === null || value === undefined) return "";
  if (column.type === "boolean") return value ? "✓" : "✗";
  if (column.type === "datetime" && typeof value === "string") {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return value;
    return format ? format.date(d) : d.toLocaleString();
  }
  if (column.type === "number" && typeof value === "number") {
    return format ? format.number(value) : value.toLocaleString();
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** Where the cell editor moves after a keyboard commit. */
export type NavigateDirection = "next" | "previous" | "up" | "down";

/** A column being edited in the UI. */
export interface EditableColumn extends ColumnDef {
  /** Stable client-side id (for keyed lists). */
  uid: string;
  /** Key of the stored column this one was loaded from (edit mode; drives renames). */
  originalKey?: string;
  /** Whether the key still follows the label automatically. */
  autoKey?: boolean;
  /** Source file column index (import mode); `null` = no source. */
  source?: number | null;
}

let uidCounter = 0;

/**
 * Creates a client-side id.
 *
 * @returns A unique id
 */
export function nextUid(): string {
  uidCounter += 1;
  return `c${uidCounter}`;
}

/**
 * Converts stored columns to editable columns.
 *
 * @param columns - Stored columns
 * @param fromStore - Whether the columns exist in the database (enables rename tracking)
 * @returns Editable columns
 */
export function toEditable(columns: ColumnDef[], fromStore: boolean): EditableColumn[] {
  return columns.map((c, i) => ({
    ...c,
    uid: nextUid(),
    originalKey: fromStore ? c.key : undefined,
    autoKey: !fromStore,
    source: fromStore ? undefined : i,
  }));
}

/**
 * Strips UI-only fields from editable columns.
 *
 * @param columns - Editable columns
 * @returns Column definitions for the API
 */
export function toColumnDefs(columns: EditableColumn[]): ColumnDef[] {
  return columns.map((c) => {
    const def: ColumnDef = { key: c.key.trim(), label: c.label.trim() || c.key.trim(), type: c.type };
    if (c.required) def.required = true;
    if (c.unique) def.unique = true;
    if (c.default !== undefined && c.default !== null && c.default !== "") def.default = c.default;
    return def;
  });
}
