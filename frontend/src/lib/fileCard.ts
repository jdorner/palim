/**
 * Pure helpers of the `file` chat card: CSV parsing for the table preview and
 * Markdown code fences for JSON and text previews.
 *
 * @module
 */

/** Longest text the card previews, in characters; the rest is cut off. */
export const FILE_TEXT_PREVIEW_MAX_CHARS = 100_000;

/** Most table rows the card shows. */
export const FILE_TABLE_PREVIEW_MAX_ROWS = 50;

/** A parsed CSV preview. */
export interface CsvPreview {
  /** The first row, used as the header. */
  header: string[];
  /** Up to `maxRows` rows after the header, each padded to the header's width. */
  rows: string[][];
  /** Number of rows after the header in the whole text. */
  totalRows: number;
}

/**
 * Parses delimited text (RFC 4180: quoted fields, doubled quotes, line breaks
 * inside quotes; CRLF or LF). Total: malformed input still yields rows.
 *
 * @param text - The file's text
 * @param delimiter - Field separator (`,` for CSV, tab for TSV)
 * @param maxRows - Most rows to keep after the header
 * @returns The header, the kept rows and the total row count
 */
export function parseCsvPreview(text: string, delimiter: string, maxRows: number): CsvPreview {
  const records: string[][] = [];
  let totalRows = 0;
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const endRecord = () => {
    record.push(field);
    field = "";
    const blank = record.length === 1 && record[0] === "";
    if (!blank) {
      // The header plus up to maxRows rows.
      if (records.length <= maxRows) records.push(record);
      totalRows++;
    }
    record = [];
  };

  for (; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
    } else if (char === '"' && field === "") {
      quoted = true;
    } else if (char === delimiter) {
      record.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else {
      field += char;
    }
  }
  if (field !== "" || record.length > 0) endRecord();

  const [header = [], ...rows] = records;
  const width = Math.max(header.length, ...rows.map((row) => row.length));
  const pad = (row: string[]) => (row.length < width ? [...row, ...Array(width - row.length).fill("")] : row);
  return { header: pad(header), rows: rows.map(pad), totalRows: Math.max(0, totalRows - 1) };
}

/**
 * Wraps text in a Markdown code fence that its content cannot close.
 *
 * @param text - The code
 * @param language - Fence language (e.g. `json`), or empty
 * @returns The fenced block
 */
export function codeFence(text: string, language: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

/**
 * Pretty-prints JSON text; leaves text that is not valid JSON as it is.
 *
 * @param text - The file's text
 * @returns The indented JSON, or the input
 */
export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/**
 * Cuts text down to the preview length.
 *
 * @param text - The file's text
 * @param max - Most characters to keep
 * @returns The kept text and whether anything was cut
 */
export function truncateText(text: string, max: number = FILE_TEXT_PREVIEW_MAX_CHARS): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}
