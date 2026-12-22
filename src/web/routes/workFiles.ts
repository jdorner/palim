/**
 * Files of the agent's work directory, for the `file` chat card.
 *
 * Handles:
 * - `GET /api/files?path=<rel>` - The file's bytes for a preview, up to
 *   {@link WORK_FILE_PREVIEW_MAX_BYTES} (413 beyond)
 * - `GET /api/files?path=<rel>&download=1` - The same as an attachment, up to
 *   {@link WORK_FILE_DOWNLOAD_MAX_BYTES}
 *
 * Reads are open to every authenticated operator (the agent, which any of them
 * can ask, reads the whole work directory anyway); portal accounts never get
 * here. The path is relative to the work directory and must resolve inside it,
 * links included (`findWorkFile`). Text is served as `text/plain` and every
 * response carries a sandboxing CSP, so no file can run script on this origin.
 */

import {
  WORK_FILE_DOWNLOAD_MAX_BYTES,
  WORK_FILE_PATH_MAX_LENGTH,
  WORK_FILE_PREVIEW_MAX_BYTES,
  workFileMimeType,
} from "@shared/workFiles";
import { type Static, Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { WORK_DIR } from "@src/config";
import { findWorkFile } from "@src/tools/workFiles";
import { Elysia } from "elysia";

/** Query of `GET /api/files`. */
const FileQuery = Type.Object({
  path: Type.String({
    minLength: 1,
    maxLength: WORK_FILE_PATH_MAX_LENGTH,
    description: "Path relative to the work dir",
  }),
  download: Type.Optional(Type.String({ description: "1 to download as an attachment" })),
});

/** Policy for served files: no script, no plugins, no subresources. */
export const FILE_CSP = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox";

/**
 * Builds a `Content-Disposition` header with an ASCII fallback and the UTF-8 name.
 *
 * @param type - `inline` or `attachment`
 * @param relPath - The file's path; its last segment is the name
 * @returns The header value
 */
export function contentDisposition(type: "inline" | "attachment", relPath: string): string {
  const name = relPath.slice(relPath.lastIndexOf("/") + 1);
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Creates the work-dir file routes.
 *
 * @param workDir - The work directory on the host (defaults to `AGENT_WORK_DIR`)
 * @returns Elysia plugin with `GET /api/files`
 */
export function workFileRoutes(workDir: string = WORK_DIR) {
  return new Elysia({ prefix: "/api/files" }).get("/", async ({ query, set }) => {
    if (!Value.Check(FileQuery, query)) {
      set.status = 400;
      return { error: "path is required" };
    }
    const { path: relPath, download } = query as Static<typeof FileQuery>;
    const found = await findWorkFile(workDir, relPath);
    if ("problem" in found) {
      set.status = found.problem === "invalid" ? 400 : 404;
      return { error: found.problem === "invalid" ? "invalid path" : "file not found" };
    }
    const asDownload = download === "1";
    const limit = asDownload ? WORK_FILE_DOWNLOAD_MAX_BYTES : WORK_FILE_PREVIEW_MAX_BYTES;
    if (found.size > limit) {
      set.status = 413;
      return { error: "file too large", size: found.size, limit };
    }
    return new Response(Bun.file(found.realPath), {
      headers: {
        "content-type": asDownload ? "application/octet-stream" : workFileMimeType(found.relPath),
        "content-length": String(found.size),
        "content-disposition": contentDisposition(asDownload ? "attachment" : "inline", found.relPath),
        "content-security-policy": FILE_CSP,
        "cache-control": "no-store",
      },
    });
  });
}
