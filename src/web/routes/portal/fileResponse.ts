/**
 * Response for a file a task or message shows in the portal.
 *
 * @module
 */

import type { TaskFileRecord } from "@src/hitl";
import { contentDisposition, FILE_CSP } from "../workFiles";

/**
 * Serves a file with a sandboxing CSP and without sniffing or caching.
 *
 * @param file - Name and type
 * @param bytes - The content
 * @param asDownload - As an attachment instead of inline
 * @returns The response
 */
export function storedFileResponse(
  file: Pick<TaskFileRecord, "name" | "mimeType">,
  bytes: Uint8Array,
  asDownload: boolean,
): Response {
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      "content-type": asDownload ? "application/octet-stream" : file.mimeType,
      "content-length": String(bytes.byteLength),
      "content-disposition": contentDisposition(asDownload ? "attachment" : "inline", file.name),
      "content-security-policy": FILE_CSP,
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
}
