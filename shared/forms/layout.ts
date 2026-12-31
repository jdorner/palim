/**
 * How a form is shown (`layout`): the order of its fields, groups and columns,
 * and blocks that show content (text, notices, files, tables).
 *
 * The layout never changes the data: `schema` alone describes the answer. A
 * field the layout leaves out is shown after it, so a required field is never
 * hidden.
 *
 * Text, file lists and table rows may come from templates of the task's source.
 * The source resolves them before the task is created; {@link settleLayout}
 * then turns resolved text into lists.
 *
 * @module
 */

import { isRecord } from "./fields";
import type { FormField, FormSpec } from "./types";

/** Tone of a `notice` block. */
export type NoticeTone = "info" | "warning" | "error";

/** Tones a `notice` may have. */
export const NOTICE_TONES: readonly NoticeTone[] = ["info", "warning", "error"];

/** A field placed with the block notation (`{ type: "field", key }`), optionally with options. */
export interface FieldBlock {
  type: "field";
  /** The field key. */
  key: string;
  /** Of a table: whether rows can be added (default true). */
  addRows?: boolean;
  /** Of a table: whether rows can be removed (default true). */
  removeRows?: boolean;
}

/** Options of a `field` block that only a table field has. */
export const TABLE_FIELD_OPTIONS = ["addRows", "removeRows"] as const;

/** A heading with content. */
export interface GroupBlock {
  type: "group";
  /** Shown only while this rule holds (see `rules.ts`). */
  visible?: string;
  /** The heading. */
  title: string;
  /** The content. */
  items: LayoutItem[];
}

/** Two or three columns side by side; on small screens they stack. */
export interface ColumnsBlock {
  type: "columns";
  /** Relative widths, one per column (default: equal). */
  widths?: number[];
  /** The content of each column. */
  items: LayoutItem[][];
}

/** Markdown text. */
export interface MarkdownBlock {
  type: "markdown";
  /** Shown only while this rule holds (see `rules.ts`). */
  visible?: string;
  /** The text. */
  text: string;
}

/** A highlighted note. */
export interface NoticeBlock {
  type: "notice";
  /** Shown only while this rule holds (see `rules.ts`). */
  visible?: string;
  /** The tone (default `info`). */
  tone?: NoticeTone;
  /** The text (Markdown). */
  text: string;
}

/**
 * A file of a task, as the portal sees it. The path stays on the server; the
 * file is fetched by its id.
 */
export interface TaskFile {
  /** Id within the task. */
  id: string;
  /** File name. */
  name: string;
  /** MIME type the file is served with. */
  mimeType: string;
  /** Size in bytes when the task was created. */
  size: number;
}

/** Previews of files. */
export interface FilesBlock {
  type: "files";
  /** Shown only while this rule holds (see `rules.ts`). */
  visible?: string;
  /** Heading above the files. */
  title?: string;
  /**
   * As authored: a path, a file object (`{ path, name? }`), a list of them, or
   * text yielding one of these (a template). In a task: {@link TaskFile}s.
   */
  files: unknown;
}

/** A column of a `table` block. */
export interface TableColumn {
  /** The key of the value in each row. */
  key: string;
  /** The heading (default: the key). */
  title: string;
}

/** A table to read. */
export interface TableBlock {
  type: "table";
  /** Shown only while this rule holds (see `rules.ts`). */
  visible?: string;
  /** Heading above the table. */
  title?: string;
  /** As authored: a list of objects, or text yielding one (a template). In a task: the list. */
  rows: unknown;
  /** The columns: keys, or `{ key, title }` (default: the keys of the first row). */
  columns?: (string | { key: string; title?: string })[];
}

/** A block of a layout. */
export type LayoutBlock =
  FieldBlock | GroupBlock | ColumnsBlock | MarkdownBlock | NoticeBlock | FilesBlock | TableBlock;

/** An entry of a layout: a field key, or a block. */
export type LayoutItem = string | LayoutBlock;

/** Block types. */
export const LAYOUT_BLOCK_TYPES = ["field", "group", "columns", "markdown", "notice", "files", "table"] as const;

/** Most entries of a layout, counted at every depth. */
export const MAX_LAYOUT_ITEMS = 200;

/** Deepest nesting of groups and columns. */
export const MAX_LAYOUT_DEPTH = 4;

/** Longest text of a `markdown` or `notice` block, in characters. */
export const MAX_LAYOUT_TEXT_LENGTH = 20_000;

/** Most rows of a `table` block. */
export const MAX_TABLE_ROWS = 500;

/** Most columns of a `table` block. */
export const MAX_TABLE_COLUMNS = 30;

/** Most files of a `files` block. */
export const MAX_LAYOUT_FILES = 50;

/**
 * Reads a list that may have been written as text (a resolved template): text
 * starting with `[` or `{` is read as JSON, an object counts as a list of one.
 *
 * @param value - The value
 * @returns The list, `[]` for nothing or empty text, or null when it is no list
 */
export function readList(value: unknown): unknown[] | null {
  if (value === undefined || value === null) return [];
  if (Array.isArray(value)) return value;
  if (isRecord(value)) return [value];
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text === "") return [];
  if (!text.startsWith("[") && !text.startsWith("{")) return null;
  try {
    return readList(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * Reads the entries of a `files` block as authored or resolved: a path, a
 * file object with a `path` (and optionally a `name`), or a list of them.
 * Plain text that is no JSON counts as one path.
 *
 * @param value - The block's `files`
 * @returns The files, or null when an entry is neither a path nor a file object
 */
export function readFileEntries(value: unknown): { path: string; name: string | null }[] | null {
  const list =
    typeof value === "string" && !/^\s*[[{]/.test(value) ? (value.trim() ? [value.trim()] : []) : readList(value);
  if (!list) return null;
  const entries: { path: string; name: string | null }[] = [];
  for (const entry of list) {
    if (typeof entry === "string" && entry.trim() !== "") {
      entries.push({ path: entry.trim(), name: null });
    } else if (isRecord(entry) && typeof entry.path === "string" && entry.path.trim() !== "") {
      entries.push({ path: entry.path.trim(), name: typeof entry.name === "string" && entry.name ? entry.name : null });
    } else {
      return null;
    }
  }
  return entries;
}

/** Whether a value is a block of a known type. */
function isBlock(item: unknown): item is LayoutBlock {
  return isRecord(item) && (LAYOUT_BLOCK_TYPES as readonly unknown[]).includes(item.type);
}

/** The field key an entry places, or null for other entries. */
export function placedKey(item: unknown): string | null {
  if (typeof item === "string") return item;
  return isRecord(item) && item.type === "field" && typeof item.key === "string" ? item.key : null;
}

/** Calls `visit` for every entry of a layout, depth first. */
export function walkLayout(items: unknown, visit: (item: unknown) => void): void {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    visit(item);
    if (!isRecord(item)) continue;
    if (item.type === "group") walkLayout(item.items, visit);
    if (item.type === "columns" && Array.isArray(item.items)) {
      for (const column of item.items) walkLayout(column, visit);
    }
  }
}

/** A field block's options, or null when it has none. */
function fieldOptions(item: unknown): Pick<FieldBlock, "addRows" | "removeRows"> | null {
  if (!isRecord(item)) return null;
  const options = Object.fromEntries(TABLE_FIELD_OPTIONS.filter((o) => item[o] !== undefined).map((o) => [o, item[o]]));
  return Object.keys(options).length > 0 ? options : null;
}

/**
 * The row options of a table field, as its layout sets them.
 *
 * @param layout - The form's layout
 * @param key - The field key
 * @returns Whether rows can be added and removed (default: both)
 */
export function tableFieldOptions(layout: unknown, key: string): { addRows: boolean; removeRows: boolean } {
  let options: ReturnType<typeof fieldOptions> = null;
  walkLayout(layout, (item) => {
    if (placedKey(item) === key) options ??= fieldOptions(item);
  });
  const { addRows, removeRows } = (options ?? {}) as Pick<FieldBlock, "addRows" | "removeRows">;
  return { addRows: addRows !== false, removeRows: removeRows !== false };
}

/** Keeps the entries of a layout that can be shown: known fields (once) and known blocks. */
function usable(items: unknown, keys: Set<string>, placed: Set<string>): LayoutItem[] {
  if (!Array.isArray(items)) return [];
  const out: LayoutItem[] = [];
  for (const item of items) {
    const key = placedKey(item);
    if (key !== null) {
      if (keys.has(key) && !placed.has(key)) {
        placed.add(key);
        const options = fieldOptions(item);
        out.push(options ? { type: "field", key, ...options } : key);
      }
    } else if (isBlock(item)) {
      if (item.type === "group") out.push({ ...item, items: usable(item.items, keys, placed) });
      else if (item.type === "columns") {
        const columns = Array.isArray(item.items) ? item.items : [];
        out.push({ ...item, items: columns.map((column) => usable(column, keys, placed)) });
      } else {
        out.push(item);
      }
    }
  }
  return out;
}

/**
 * The layout to show: the form's `layout` with every field the layout leaves
 * out appended, in field order. Without a layout, the fields one below the
 * other. Field blocks without options become field keys; unknown fields, repeated fields and
 * unknown blocks are left out (a saved form has none; see `checkForm`).
 *
 * @param form - The form, or null for none
 * @param fields - The form's fields (`formFields`), or only the ones to show
 * @returns The entries
 */
export function layoutItems(form: FormSpec | null, fields: FormField[]): LayoutItem[] {
  const keys = new Set(fields.map((f) => f.key));
  const placed = new Set<string>();
  const items = usable(form?.layout, keys, placed);
  for (const field of fields) if (!placed.has(field.key)) items.push(field.key);
  return items;
}

/**
 * The files of a `files` block in a task. Entries that are no task file are
 * left out.
 *
 * @param block - The block
 * @returns The files
 */
export function taskFiles(block: FilesBlock): TaskFile[] {
  if (!Array.isArray(block.files)) return [];
  return block.files.filter(
    (f): f is TaskFile =>
      isRecord(f) &&
      typeof f.id === "string" &&
      typeof f.name === "string" &&
      typeof f.mimeType === "string" &&
      typeof f.size === "number",
  );
}

/**
 * The columns of a `table` block: its `columns`, else the keys of the first row.
 *
 * @param block - The block
 * @returns At most {@link MAX_TABLE_COLUMNS} columns
 */
export function tableColumns(block: TableBlock): TableColumn[] {
  const declared = Array.isArray(block.columns) ? block.columns : null;
  const columns: TableColumn[] = [];
  if (declared) {
    for (const c of declared) {
      if (typeof c === "string") columns.push({ key: c, title: c });
      else if (isRecord(c) && typeof c.key === "string") {
        columns.push({ key: c.key, title: typeof c.title === "string" && c.title ? c.title : c.key });
      }
    }
  } else {
    const first = tableRows(block)[0];
    for (const key of Object.keys(first ?? {})) columns.push({ key, title: key });
  }
  return columns.slice(0, MAX_TABLE_COLUMNS);
}

/**
 * The rows of a `table` block in a task. Entries that are no object are left out.
 *
 * @param block - The block
 * @returns At most {@link MAX_TABLE_ROWS} rows
 */
export function tableRows(block: TableBlock): Record<string, unknown>[] {
  const rows = Array.isArray(block.rows) ? block.rows : [];
  return rows.filter(isRecord).slice(0, MAX_TABLE_ROWS);
}

/**
 * Turns the resolved values of a layout into their final shape: the `rows` of
 * a table, written as text by a template, become a list. Files are left as
 * they are; the task's source turns them into {@link TaskFile}s.
 *
 * @param layout - The layout after template resolution
 * @returns The layout, or the problems (dot paths with messages)
 */
export function settleLayout(
  layout: unknown,
): { ok: true; layout: unknown } | { ok: false; problems: { path: string; message: string }[] } {
  const problems: { path: string; message: string }[] = [];
  const settle = (items: unknown, path: string): unknown => {
    if (!Array.isArray(items)) return items;
    return items.map((item, i) => {
      const at = `${path}[${i}]`;
      if (!isRecord(item)) return item;
      if (item.type === "group") return { ...item, items: settle(item.items, `${at}.items`) };
      if (item.type === "columns" && Array.isArray(item.items)) {
        return { ...item, items: item.items.map((column, c) => settle(column, `${at}.items[${c}]`)) };
      }
      if (item.type === "table") {
        const rows = readList(item.rows);
        if (!rows?.every(isRecord)) {
          problems.push({ path: `${at}.rows`, message: "must be a list of objects" });
          return item;
        }
        if (rows.length > MAX_TABLE_ROWS) {
          problems.push({
            path: `${at}.rows`,
            message: `a table has at most ${MAX_TABLE_ROWS} rows, this one has ${rows.length}`,
          });
          return item;
        }
        return { ...item, rows };
      }
      return item;
    });
  };
  const settled = settle(layout, "layout");
  return problems.length > 0 ? { ok: false, problems } : { ok: true, layout: settled };
}
