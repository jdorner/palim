/**
 * File fields: what they accept and the shape of their values.
 *
 * A client uploads each file on its own and submits only a reference to it
 * (`{ id }`). The server replaces the reference with a {@link FormFile}, so a
 * process reading the answer never sees an upload id.
 *
 * @module
 */

import { formFields, isRecord } from "./fields";
import type { FormField, FormSpec, JsonSchema } from "./types";

/** Size limit of a file without `maxSizeMb`, in MB. */
export const DEFAULT_FILE_SIZE_MB = 20;

/** Largest `maxSizeMb`. */
export const MAX_FILE_SIZE_MB = 50;

/** Most files of a field without `maxItems`. */
export const DEFAULT_FILE_COUNT = 20;

/** Largest `maxItems` of a file field. */
export const MAX_FILE_COUNT = 50;

/** A file in a submitted answer, before the server resolves it. */
export interface FileRef {
  /** Id of the upload. */
  id: string;
}

/** A file in accepted data. */
export interface FormFile {
  /** Where the file is, relative to the work directory. */
  path: string;
  /** File name. */
  name: string;
  /** MIME type. */
  mimeType: string;
  /** Size in bytes. */
  size: number;
}

/** What a file field accepts. */
export interface FileRules {
  /** Accepted types (`accept` attribute syntax); null = any. */
  accept: string | null;
  /** Largest size of one file, in MB. */
  maxSizeMb: number;
  /** Most files. */
  maxFiles: number;
}

/**
 * Whether a field takes files.
 *
 * @param field - The field
 * @returns True for `file` and `files`
 */
export function isFileField(field: Pick<FormField, "kind">): boolean {
  return field.kind === "file" || field.kind === "files";
}

/**
 * Reads what a file field accepts.
 *
 * @param field - A `file` or `files` field
 * @returns The rules, with defaults applied
 */
export function fileRules(field: FormField): FileRules {
  const node = field.kind === "files" ? (field.schema.items as JsonSchema) : field.schema;
  const { maxItems } = field.schema;
  return {
    accept: typeof node.accept === "string" && node.accept.trim() !== "" ? node.accept.trim() : null,
    maxSizeMb: typeof node.maxSizeMb === "number" ? Math.min(node.maxSizeMb, MAX_FILE_SIZE_MB) : DEFAULT_FILE_SIZE_MB,
    maxFiles:
      field.kind === "file"
        ? 1
        : typeof maxItems === "number"
          ? Math.min(maxItems, MAX_FILE_COUNT)
          : DEFAULT_FILE_COUNT,
  };
}

/**
 * Whether a file matches an `accept` list (HTML `accept` attribute syntax:
 * comma-separated MIME types, `type/*` wildcards, and `.ext` suffixes).
 *
 * @param accept - The accept list; null or blank accepts everything
 * @param mimeType - The file's MIME type
 * @param filename - The file's name (for `.ext` entries)
 * @returns True when the file is accepted
 */
export function matchesAccept(accept: string | null, mimeType: string, filename: string): boolean {
  const tokens = (accept ?? "")
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const mime = mimeType.toLowerCase();
  const name = filename.toLowerCase();
  return tokens.some((token) => {
    if (token.startsWith(".")) return name.endsWith(token);
    if (token.endsWith("/*")) return mime.startsWith(token.slice(0, -1));
    return mime === token;
  });
}

/** JSON Schema of a {@link FormFile}. */
const FILE_VALUE_SCHEMA = {
  path: { type: "string" },
  name: { type: "string" },
  mimeType: { type: "string" },
  size: { type: "number" },
};

/**
 * The JSON Schema of a form's accepted data. It is the form's own schema, with
 * the properties of the file objects that replace uploads.
 *
 * @param form - The form
 * @returns The schema
 */
export function formDataSchema(form: FormSpec): JsonSchema {
  const { properties } = form.schema;
  if (!isRecord(properties)) return form.schema;
  const next: Record<string, unknown> = { ...properties };
  for (const { key, kind, schema } of formFields(form)) {
    if (kind === "file") next[key] = { ...schema, properties: FILE_VALUE_SCHEMA };
    if (kind === "files") {
      next[key] = { ...schema, items: { ...(schema.items as JsonSchema), properties: FILE_VALUE_SCHEMA } };
    }
  }
  return { ...form.schema, properties: next };
}
