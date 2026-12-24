/**
 * Messages of workflow runs to the people who started them from the portal.
 *
 * @module
 */

import { readFileEntries } from "@shared/forms";
import { TASK_FILE_PROBLEMS, type TaskFileRecord, type TaskFileSource } from "@src/hitl";
import { nanoid } from "nanoid";
import type { PortalSubmissions } from "./submissions";
import type { PortalMessageInput } from "./types";

/** Longest text of a message, in characters. */
const MESSAGE_MAX_LENGTH = 20_000;

/** Most files of a message. */
const MESSAGE_MAX_FILES = 20;

/**
 * Sends a message to the person who started a run from the portal. Its files
 * are fixed: they are shown only while their content stays the same.
 *
 * @param deps - Submission records and the work directory's files
 * @param runId - The run
 * @param message - Text and files
 * @returns False when the run was not started from the portal (nothing is sent)
 * @throws Error when the message is empty or too long, or a file cannot be shown
 */
export async function sendPortalMessage(
  deps: { submissions: PortalSubmissions; files: TaskFileSource },
  runId: string,
  message: PortalMessageInput,
): Promise<boolean> {
  const body = message.body.trim();
  if (body.length > MESSAGE_MAX_LENGTH) throw new Error(`The message is longer than ${MESSAGE_MAX_LENGTH} characters`);
  const entries = message.files.flatMap((value) => {
    const read = readFileEntries(value);
    if (!read) throw new Error("files must name files by path");
    return read;
  });
  if (entries.length > MESSAGE_MAX_FILES) throw new Error(`A message has at most ${MESSAGE_MAX_FILES} files`);
  if (!body && entries.length === 0) throw new Error("The message is empty");
  if (!deps.submissions.hasRun(runId)) return false;

  const files: TaskFileRecord[] = [];
  for (const entry of entries) {
    const found = await deps.files.find(entry.path);
    if ("problem" in found) throw new Error(`files: "${entry.path}" ${TASK_FILE_PROBLEMS[found.problem]}`);
    files.push({ ...found, id: nanoid(12), name: entry.name ?? found.path.slice(found.path.lastIndexOf("/") + 1) });
  }
  return deps.submissions.addMessage(runId, { body, files });
}
