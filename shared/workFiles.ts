/**
 * Files in the agent's work directory as the `file` chat card and
 * `GET /api/files` see them: how a path is normalized, what kind of preview a
 * file gets, and how large a file may be to preview or download.
 *
 * @module
 */

/** How the `file` card previews a file. */
export type WorkFileKind = "image" | "markdown" | "csv" | "json" | "text" | "other";

/** Largest file `GET /api/files` returns for a preview, in bytes. */
export const WORK_FILE_PREVIEW_MAX_BYTES = 5 * 1024 * 1024;

/** Largest file `GET /api/files?download=1` returns, in bytes (the sandbox's read limit). */
export const WORK_FILE_DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024;

/** Longest work-dir path accepted, in characters. */
export const WORK_FILE_PATH_MAX_LENGTH = 512;

/** Image extensions and their MIME types. SVG is shown only through `<img>`, where scripts never run. */
const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

/** Extensions shown as plain text. */
const TEXT_EXTENSIONS = new Set([
  "txt",
  "log",
  "yaml",
  "yml",
  "toml",
  "ini",
  "xml",
  "html",
  "htm",
  "css",
  "js",
  "ts",
  "py",
  "sh",
  "sql",
  "json5",
  "jsonl",
  "ndjson",
  "env",
  "eml",
]);

/**
 * The lowercased extension of a path, without the dot.
 *
 * @param path - A file path
 * @returns The extension, or `""` when there is none
 */
export function workFileExtension(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/**
 * Decides how a file is previewed, by its extension.
 *
 * @param path - A file path
 * @returns The preview kind
 */
export function workFileKind(path: string): WorkFileKind {
  const ext = workFileExtension(path);
  if (ext in IMAGE_TYPES) return "image";
  if (ext === "md" || ext === "markdown") return "markdown";
  if (ext === "csv" || ext === "tsv") return "csv";
  if (ext === "json") return "json";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  return "other";
}

/**
 * The MIME type `GET /api/files` serves a file with. Everything readable as
 * text is served as `text/plain`, so no file is ever interpreted as HTML.
 *
 * @param path - A file path
 * @returns The MIME type
 */
export function workFileMimeType(path: string): string {
  const kind = workFileKind(path);
  if (kind === "image") return IMAGE_TYPES[workFileExtension(path)] ?? "application/octet-stream";
  if (kind === "other") return "application/octet-stream";
  return "text/plain; charset=utf-8";
}

/**
 * Normalizes a path relative to the work directory: forward slashes, no
 * leading slash, no `.` segments, no empty segments. Total.
 *
 * @param path - A relative path, as a client or the card entry gives it
 * @returns The normalized path, or `null` when it is empty, too long, absolute
 *   on Windows, contains a NUL byte, or climbs out with `..`
 */
export function normalizeWorkPath(path: string): string | null {
  if (typeof path !== "string" || path.length === 0 || path.length > WORK_FILE_PATH_MAX_LENGTH) return null;
  if (path.includes("\0") || /^[a-zA-Z]:/.test(path)) return null;
  const segments: string[] = [];
  for (const segment of path.replaceAll("\\", "/").split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join("/") : null;
}

/**
 * Formats a byte count for people (`512 B`, `12.3 KB`, `4.0 MB`). Decimal
 * point as given by `formatNumber`, so callers can localize it.
 *
 * @param bytes - The size
 * @param formatNumber - Formats a number with one fraction digit (defaults to `toFixed(1)`)
 * @returns The formatted size
 */
export function formatByteSize(bytes: number, formatNumber: (n: number) => string = (n) => n.toFixed(1)): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${formatNumber(value)} ${units[unit]}`;
}
