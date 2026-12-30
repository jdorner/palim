/**
 * Finding and reading the workflow file a decision is about, and the answers
 * the decision routes share.
 *
 * @module
 */

import path from "node:path";
import type { Logger } from "@ext/types";
import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { loadSingleWorkflow } from "../dagLoader";
import type { DagWorkflowDefinition } from "../schemas";
import { definitionHash } from "../versionStore";

/**
 * The 400 for a request body that does not match its schema.
 *
 * @param schema - The expected shape
 * @param body - The request body
 * @returns The response, naming what is wrong
 */
export function invalidBody(schema: TSchema, body: unknown): Response {
  const details = [...Value.Errors(schema, body)].map((e) => `${e.path}: ${e.message}`).join(", ");
  return Response.json({ error: "Validation failed", details }, { status: 400 });
}

/**
 * Finds the JSON5 file in the workflows directory that defines a workflow.
 *
 * @param workflowsDir - Directory holding the workflow JSON5 files
 * @param name - Workflow name (the file's `name` field, not its file name)
 * @returns Absolute path of the file, or `null` if none defines the workflow
 */
export async function findWorkflowFile(workflowsDir: string, name: string): Promise<string | null> {
  const glob = new Bun.Glob("*.json5");
  for (const entry of glob.scanSync({ cwd: workflowsDir, absolute: false })) {
    try {
      const content = await Bun.file(path.join(workflowsDir, entry)).text();
      const parsed = Bun.JSON5.parse(content) as Record<string, unknown>;
      if (parsed?.name === name) return path.join(workflowsDir, entry);
    } catch {
      // skip unreadable files
    }
  }
  return null;
}

/**
 * Reads the file a decision is about, straight from disk, so the decision
 * never rests on a copy the file watcher has not updated yet.
 *
 * @param workflowsDir - Directory holding the workflow JSON5 files
 * @param name - The workflow name
 * @param hash - The hash of the definition the user saw
 * @param logger - Logger for the reason an invalid file is skipped
 * @returns The file and its definition, or null when the file holds another one by now
 */
export async function readSeenFile(
  workflowsDir: string,
  name: string,
  hash: string,
  logger: Logger,
): Promise<{ file: string; definition: DagWorkflowDefinition } | null> {
  const file = await findWorkflowFile(workflowsDir, name);
  const definition = file ? await loadSingleWorkflow(file, logger) : null;
  return file && definition && definitionHash(definition) === hash ? { file, definition } : null;
}

/**
 * The 409 for a decision on a definition that is no longer the one in the file.
 *
 * @returns The response
 */
export function fileChanged(): Response {
  return Response.json({ error: "The workflow file has changed in the meantime. Check it again." }, { status: 409 });
}
