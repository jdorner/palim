/**
 * Human-in-the-loop (HITL) module.
 *
 * Human tasks are work items that background processes (v1: workflow
 * `humanTask` steps) create for people to answer through the portal. Provides
 * the SQLite-backed {@link TaskStore} and the {@link createHitlService}
 * service (visibility, lifecycle, source callbacks, change notifications), and
 * the {@link createTaskNotifier} that tells assignees about their tasks.
 *
 * @module
 */

export { createRecipientDirectory, createUserDirectory } from "./directory";
export {
  type CreateTaskInput,
  createHitlService,
  type HitlChange,
  type HitlDirectory,
  HitlError,
  type HitlService,
  type HitlViewer,
} from "./hitlService";
export { TASK_FILE_PROBLEMS, type TaskFileRecord, type TaskFileSource, workDirTaskFiles } from "./taskFiles";
export { createTaskNotifier, type TaskNotifier } from "./taskNotifier";
export { TaskStore } from "./taskStore";
