/**
 * Keeps the in-memory workflow store in sync with the workflow files, one file
 * at a time.
 *
 * A workflow's name comes from its `name` field, not its file name, so the
 * index remembers which workflow each file defines. That lets a single-file
 * reload drop the right entry when a file becomes invalid, is deleted, or
 * renames its workflow, without rescanning the whole directory.
 *
 * It also keeps why each skipped file is not loaded (invalid, or a duplicate
 * name), so the API and the sandbox CLI can report it instead of the workflow
 * silently missing.
 *
 * A file skipped for a duplicate name keeps its definition, and takes over
 * the name once the file that has it lets go of it (deleted, broken, or
 * renamed its workflow). So renaming a workflow file works whichever order
 * the watcher reports the new and the old file in.
 *
 * @module
 */

import type { Logger } from "@ext/types";
import type { WorkflowLoadError } from "@shared/workflows";
import type { DagWorkflowDefinition } from "./schemas";

/** A workflow definition and the file (relative to the workflows directory) it was loaded from. */
export interface LoadedWorkflowFile {
  file: string;
  definition: DagWorkflowDefinition;
}

/**
 * Explains why a workflow name is missing from the store.
 *
 * @param name - Workflow name that was not found
 * @param loadError - The load error that explains it, if any (from {@link WorkflowFileIndex.loadErrorFor})
 * @returns `Workflow not found: <name>`, or which file is broken and why
 */
export function missingWorkflowMessage(name: string, loadError: WorkflowLoadError | undefined): string {
  if (!loadError) return `Workflow not found: ${name}`;
  return `Workflow "${name}" is not loaded because ${loadError.file} is invalid: ${loadError.error}`;
}

/**
 * Whether a file gives way to any other file with the same workflow name.
 *
 * @param definition - The file's definition
 * @returns True for a file that was switched off with `enabled: false`
 */
function yieldsName(definition: DagWorkflowDefinition): boolean {
  // COMPAT(workflow-approval): files with `enabled: false` were not loaded at all, so one could sit
  // next to the active file with the same name, e.g. as a backup. It must not take its place now.
  // Removable in a major release together with the `enabled` field.
  // See OpenTodo "COMPAT(workflow-approval)".
  return definition.enabled === false;
}

/** Per-file updates of a workflow store. */
export interface WorkflowFileIndex {
  /**
   * Replaces the whole store with a full directory scan.
   *
   * @param loaded - The valid workflows found, in scan order (first file wins a duplicate name, see {@link yieldsName})
   * @param errors - Why the other files of the scan were skipped as invalid
   */
  replaceAll(loaded: LoadedWorkflowFile[], errors?: WorkflowLoadError[]): void;
  /**
   * Applies the current state of one file.
   *
   * @param file - File name relative to the workflows directory
   * @param definition - The file's valid definition, or `null` when it is gone or invalid
   * @param error - Why the file is invalid, when `definition` is `null` for that reason
   */
  applyFile(file: string, definition: DagWorkflowDefinition | null, error?: WorkflowLoadError): void;
  /**
   * Lists the files that are currently not loaded because of an error.
   *
   * @returns The load errors, sorted by file name
   */
  loadErrors(): WorkflowLoadError[];
  /**
   * Finds the load error that explains why a workflow is missing: a broken
   * file whose `name` (or, when unreadable, file name) matches, or the file
   * that defined it before an edit broke it.
   *
   * @param name - Workflow name that was not found in the store
   * @returns The matching load error, or `undefined` when none explains it
   */
  loadErrorFor(name: string): WorkflowLoadError | undefined;
}

/**
 * Creates the index for a store. The store stays the single source of truth
 * for lookups; routes may still update entries of existing workflows directly.
 *
 * @param store - Workflow definitions by name
 * @param log - Logger for the reload messages
 * @param onRenamed - Called when a file defines a workflow with another name than before
 * @returns The index
 */
export function createWorkflowFileIndex(
  store: Map<string, DagWorkflowDefinition>,
  log: Logger,
  onRenamed?: (previous: string, name: string) => void,
): WorkflowFileIndex {
  /** Workflow name defined by each loaded file. */
  const nameByFile = new Map<string, string>();
  /** Why each skipped file is not loaded. */
  const errorByFile = new Map<string, WorkflowLoadError>();
  /** Definitions of the files skipped because another file has their name. */
  const duplicateByFile = new Map<string, DagWorkflowDefinition>();

  function duplicateError(file: string, name: string, owner: string): WorkflowLoadError {
    return { file, name, error: `Duplicate workflow name "${name}" (already defined in ${owner})` };
  }

  function fileDefining(name: string): string | undefined {
    for (const [file, n] of nameByFile) if (n === name) return file;
    return undefined;
  }

  function skipDuplicate(file: string, definition: DagWorkflowDefinition, owner: string): WorkflowLoadError {
    duplicateByFile.set(file, definition);
    const error = duplicateError(file, definition.name, owner);
    errorByFile.set(file, error);
    return error;
  }

  /**
   * Hands a name no file defines any more to the first file (by file name)
   * that was skipped for it, and points the remaining duplicates at that file.
   */
  function releaseName(name: string): void {
    if (store.has(name)) return;
    const waiting = [...duplicateByFile]
      .filter(([, d]) => d.name === name)
      .sort(([a, da], [b, db]) => Number(yieldsName(da)) - Number(yieldsName(db)) || a.localeCompare(b));
    const next = waiting.shift();
    if (!next) return;
    const [file, definition] = next;
    duplicateByFile.delete(file);
    errorByFile.delete(file);
    store.set(name, definition);
    nameByFile.set(file, name);
    log.info(`Loaded workflow "${name}" from ${file}, which no longer duplicates another file`);
    for (const [other] of waiting) {
      const error = errorByFile.get(other);
      if (error) errorByFile.set(other, { ...error, ...duplicateError(other, name, file) });
    }
  }

  /** Takes a workflow name away from the file that has it, which waits as a duplicate from then on. */
  function displaceOwner(owner: string, name: string, file: string): void {
    const definition = store.get(name)!;
    nameByFile.delete(owner);
    store.delete(name);
    skipDuplicate(owner, definition, file);
  }

  function removeFile(file: string): void {
    const previous = nameByFile.get(file);
    if (previous === undefined) return;
    nameByFile.delete(file);
    if (store.delete(previous)) log.info(`Removed workflow "${previous}" (${file})`);
    releaseName(previous);
  }

  return {
    replaceAll(loaded, errors = []) {
      store.clear();
      nameByFile.clear();
      errorByFile.clear();
      duplicateByFile.clear();
      for (const error of errors) errorByFile.set(error.file, error);
      const byPrecedence = loaded.toSorted(
        (a, b) => Number(yieldsName(a.definition)) - Number(yieldsName(b.definition)),
      );
      for (const { file, definition } of byPrecedence) {
        if (store.has(definition.name)) {
          log.warn(`Duplicate workflow name "${definition.name}" from ${file}, skipping`);
          skipDuplicate(file, definition, fileDefining(definition.name)!);
          continue;
        }
        store.set(definition.name, definition);
        nameByFile.set(file, definition.name);
      }
    },

    applyFile(file, definition, error) {
      errorByFile.delete(file);
      duplicateByFile.delete(file);
      if (!definition) {
        const previous = nameByFile.get(file);
        removeFile(file);
        if (error) errorByFile.set(file, previous === undefined ? error : { ...error, unloaded: previous });
        return;
      }
      let owner = fileDefining(definition.name);
      if (owner !== undefined && owner !== file && !yieldsName(definition) && yieldsName(store.get(definition.name)!)) {
        displaceOwner(owner, definition.name, file);
        owner = undefined;
      }
      if (owner !== undefined && owner !== file) {
        // Same rule as a full scan: the file that has the name keeps it.
        log.warn(`Duplicate workflow name "${definition.name}" from ${file} (already defined in ${owner}), skipping`);
        const previous = nameByFile.get(file);
        removeFile(file);
        const duplicate = skipDuplicate(file, definition, owner);
        if (previous !== undefined) errorByFile.set(file, { ...duplicate, unloaded: previous });
        return;
      }
      const previous = nameByFile.get(file);
      store.set(definition.name, definition);
      nameByFile.set(file, definition.name);
      if (previous !== undefined && previous !== definition.name) {
        store.delete(previous);
        log.info(`Workflow "${previous}" was renamed to "${definition.name}" (${file})`);
        releaseName(previous);
        onRenamed?.(previous, definition.name);
      }
      log.info(
        `Reloaded workflow "${definition.name}" (${Object.keys(definition.steps).length} steps, ${definition.edges.length} edges) from ${file}`,
      );
    },

    loadErrors() {
      return [...errorByFile.values()].sort((a, b) => a.file.localeCompare(b.file));
    },

    loadErrorFor(name) {
      const errors = [...errorByFile.values()];
      return (
        errors.find((e) => e.name === name) ??
        errors.find((e) => e.unloaded === name) ??
        errors.find((e) => e.name === undefined && e.file === `${name}.json5`)
      );
    },
  };
}
