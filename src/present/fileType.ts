/**
 * The `file` chat card type: a file of the agent's work directory, previewed
 * in the chat (image, Markdown, CSV, JSON, text). The entry stores the path
 * relative to the work directory; the card loads the file through
 * `GET /api/files` with the viewer's session.
 *
 * @module
 */

import { formatByteSize, WORK_FILE_PREVIEW_MAX_BYTES, workFileExtension, workFileKind } from "../../shared/workFiles";
import { SANDBOX_WORK_DIR } from "../tools/sandboxPaths";
import { findWorkFile, sandboxPathToWorkPath } from "../tools/workFiles";
import type { PresentCallContext } from "./registry";
import { registerPresentType } from "./registry";

/** Labels of the preview kinds, for the summary. */
const KIND_LABELS = { image: "image", markdown: "Markdown", csv: "table", json: "JSON", text: "text" } as const;

/**
 * Resolves the agent's path against the shell's directory.
 *
 * @param ref - The path the agent gave
 * @param context - Where the call runs
 * @returns The path relative to the work directory, or `null` outside it
 */
function workPath(ref: string, context: PresentCallContext): string | null {
  return sandboxPathToWorkPath(SANDBOX_WORK_DIR, context.cwd, ref);
}

/**
 * Registers the `file` card type.
 *
 * @param workDir - The work directory on the host
 * @returns A function that unregisters the type again
 * @throws {Error} If a type named `file` is already registered
 */
export function registerFilePresentType(workDir: string): () => void {
  return registerPresentType("file", {
    description:
      "A file from the work directory, previewed in the chat: images, Markdown, CSV/TSV as a table, JSON and text. " +
      "Other files get a download button. Use it to show results instead of pasting them into your answer.",
    refHint: "<path>",
    validate: async (ref, _data, context) => {
      const relPath = workPath(ref, context);
      if (!relPath) return `${ref} is not inside the work directory (${SANDBOX_WORK_DIR})`;
      const found = await findWorkFile(workDir, relPath);
      if (!("problem" in found)) return undefined;
      if (found.problem === "not_a_file") return `${ref} is a directory, not a file`;
      return `File not found: ${ref}`;
    },
    canonicalRef: (ref, context) => workPath(ref, context) ?? ref,
    summarize: async (ref, _data, context) => {
      const relPath = workPath(ref, context) ?? ref;
      const found = await findWorkFile(workDir, relPath);
      const size = "problem" in found ? "" : `, ${formatByteSize(found.size)}`;
      const kind = workFileKind(relPath);
      const label = kind === "other" ? workFileExtension(relPath).toUpperCase() || "file" : KIND_LABELS[kind];
      const tooLarge =
        !("problem" in found) && kind !== "other" && found.size > WORK_FILE_PREVIEW_MAX_BYTES
          ? "; too large to preview, the user can download it"
          : "";
      return `File ${relPath} (${label}${size})${tooLarge}`;
    },
  });
}
