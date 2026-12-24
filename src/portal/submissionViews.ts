/**
 * Submissions as the person who sent them sees them.
 *
 * Combines the record with the state of its run and the run's open tasks. Only
 * what concerns the person gets out: never step names, failure reasons, or who
 * reviews it.
 *
 * @module
 */

import type { TaskFile } from "@shared/forms";
import {
  type PortalSubmission,
  type PortalSubmissionDetail,
  type PortalSubmissionPage,
  WORKFLOW_TASK_SOURCE,
} from "@shared/portal";
import type { HitlService, HitlViewer, TaskFileRecord, TaskFileSource } from "@src/hitl";
import type { PortalLauncherRegistry } from "./launchers";
import type { PortalSubmissions, SubmissionRecord } from "./submissions";

/** The caller submissions are shown to. */
export interface SubmissionViewer extends HitlViewer {
  /** Whether the caller may answer tasks at all. Without it, no task waits for them. */
  canAnswerTasks: boolean;
}

/** Dependencies of {@link createSubmissionViews}. */
export interface SubmissionViewsDeps {
  submissions: PortalSubmissions;
  launchers: Pick<PortalLauncherRegistry, "runState">;
  hitl: Pick<HitlService, "listOpenBySource" | "viewFor">;
  /** Files of the work directory that messages show. */
  files: TaskFileSource;
}

/** Shows submissions to the people who sent them. */
export interface SubmissionViews {
  /**
   * Lists the viewer's submissions, newest first.
   *
   * @param viewer - The caller
   * @param options - Page size and the `nextCursor` of the previous page
   * @returns A page, or null when the cursor is invalid
   */
  list(viewer: SubmissionViewer, options: { limit: number; cursor?: string }): PortalSubmissionPage | null;
  /**
   * Returns a submission with its messages and the tasks waiting for the viewer.
   *
   * @param id - Submission ID
   * @param viewer - The caller
   * @returns The submission, or null when it does not exist or is someone else's
   */
  get(id: string, viewer: SubmissionViewer): PortalSubmissionDetail | null;
  /**
   * Reads a file of a message.
   *
   * @param id - Submission ID
   * @param fileId - File ID
   * @param viewer - The caller
   * @returns The file, or `gone` (also for a file the viewer may not see) / `changed` since the message was sent
   */
  file(
    id: string,
    fileId: string,
    viewer: SubmissionViewer,
  ): Promise<{ ok: true; file: TaskFileRecord; bytes: Uint8Array } | { ok: false; reason: "gone" | "changed" }>;
}

/** Decodes a list cursor, or returns null on garbage. */
function decodeCursor(cursor: string): { submittedAt: number; id: string } | null {
  const [, at, id] = /^(\d{1,16})\.(.+)$/.exec(cursor) ?? [];
  return at && id ? { submittedAt: Number(at), id } : null;
}

/**
 * Creates the submission views.
 *
 * @param deps - Submission records, run states, tasks, and files
 * @returns The views
 */
export function createSubmissionViews({ submissions, launchers, hitl, files }: SubmissionViewsDeps): SubmissionViews {
  /** The status of a submission and the open tasks that wait for the viewer. */
  function progress(
    record: SubmissionRecord,
    viewer: SubmissionViewer,
  ): Pick<PortalSubmissionDetail, "status" | "tasks"> {
    const state = launchers.runState(record.runId);
    if (state !== "active") return { status: state === "completed" ? "done" : "failed", tasks: [] };
    const open = hitl.listOpenBySource(WORKFLOW_TASK_SOURCE, record.runId);
    // Managers may answer every task, but only assigned ones wait for them.
    const mine = viewer.canAnswerTasks ? open.filter((task) => hitl.viewFor(task, viewer)?.assignedToMe) : [];
    if (mine.length > 0) {
      const tasks = mine.sort((a, b) => a.createdAt - b.createdAt).map(({ id, title }) => ({ id, title }));
      return { status: "waiting_for_you", tasks };
    }
    return { status: open.length > 0 ? "in_review" : "running", tasks: [] };
  }

  const base = ({ id, workflow, title, submittedAt }: SubmissionRecord): Omit<PortalSubmission, "status"> => ({
    id,
    workflow,
    title,
    submittedAt,
  });
  const toWireFile = ({ id, name, mimeType, size }: TaskFileRecord): TaskFile => ({ id, name, mimeType, size });

  return {
    list(viewer, { limit, cursor }) {
      const before = cursor === undefined ? undefined : decodeCursor(cursor);
      if (before === null) return null;
      const rows = submissions.list(viewer.userId, limit + 1, before);
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        submissions: page.map((record) => ({ ...base(record), status: progress(record, viewer).status })),
        nextCursor: rows.length > limit && last ? `${last.submittedAt}.${last.id}` : null,
      };
    },

    get(id, viewer) {
      const record = submissions.get(id, viewer.userId);
      if (!record) return null;
      const messages = submissions
        .messages(record.id)
        .map((m) => ({ id: m.id, at: m.createdAt, body: m.body, files: m.files.map(toWireFile) }));
      return { ...base(record), ...progress(record, viewer), messages };
    },

    async file(id, fileId, viewer) {
      const record = submissions.get(id, viewer.userId);
      const file =
        record &&
        submissions
          .messages(record.id)
          .flatMap((m) => m.files)
          .find((f) => f.id === fileId);
      if (!file) return { ok: false, reason: "gone" };
      const read = await files.read(file);
      return read.ok ? { ok: true, file, bytes: read.bytes } : read;
    },
  };
}
