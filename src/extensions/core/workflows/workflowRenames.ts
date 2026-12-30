/**
 * Recognizes workflows whose `name` was changed.
 *
 * Everything Palim stores about a workflow hangs on its name, so to the store
 * a renamed workflow is a deleted one and a new one. This module notices that
 * both are the same and records it (`renamed_from` in `workflow_bindings`).
 * Nothing is taken over yet: secrets and connections are granted by name, so
 * only a person's approval of the new name does that (`approveDefinition`).
 *
 * @module
 */

import type { Logger } from "@ext/types";
import { getBinding, listBindings, setRenamedFrom } from "./approvalStore";
import * as dagRunStore from "./dagRunStore";
import type { DagWorkflowDefinition } from "./schemas";
import { definitionHash, hasVersionWithContent, listVersions, newestVersionNumbers } from "./versionStore";

/** Notices renames in the workflow files. */
export interface RenameTracker {
  /**
   * Records that a file which defined one workflow now defines another.
   *
   * @param previous - The name the file had until now
   * @param name - Its name now
   */
  fileRenamed(previous: string, name: string): void;
  /**
   * Compares the loaded workflows with those that vanished. Call it whenever
   * the workflow files were read. Finds a new workflow with the content of a
   * vanished one, and drops records whose old workflow is back.
   */
  filesChanged(): void;
}

/** Whether anything is stored about a workflow that a rename could take over. */
function hasHistory(name: string): boolean {
  return (
    getBinding(name).approvedVersionId !== null ||
    listVersions(name).length > 0 ||
    dagRunStore.getStatuses(name).length > 0
  );
}

/**
 * Creates the tracker over the live workflow store.
 *
 * @param store - The loaded workflow files, keyed by workflow name
 * @param isInvalid - Whether the file of a workflow exists but is invalid
 * @param log - Logger
 * @returns The tracker
 */
export function createRenameTracker(
  store: ReadonlyMap<string, DagWorkflowDefinition>,
  isInvalid: (name: string) => boolean,
  log: Logger,
): RenameTracker {
  /** What each file contained last, to recognize a change nobody approved or ran yet. */
  const lastSeen = new Map<string, DagWorkflowDefinition>();

  const isGone = (name: string) => !store.has(name) && !isInvalid(name);
  const isNew = (name: string) => {
    const { approvedVersionId, renamedFrom } = getBinding(name);
    return approvedVersionId === null && renamedFrom === null;
  };

  function record(previous: string, name: string): void {
    setRenamedFrom(name, previous);
    log.info(`Workflow "${name}" is recognized as the renamed "${previous}" and waits for approval`);
  }

  /** Vanished workflows no loaded one is recognized as yet. */
  function vanished(): string[] {
    const taken = new Set(listBindings().flatMap((b) => (isGone(b.workflowName) ? [] : (b.renamedFrom ?? []))));
    const known = new Set([
      ...newestVersionNumbers().keys(),
      ...listBindings().map((b) => b.workflowName),
      ...lastSeen.keys(),
    ]);
    return [...known].filter((name) => isGone(name) && !taken.has(name) && hasHistory(name)).sort();
  }

  function hasContentOf(definition: DagWorkflowDefinition, previous: string): boolean {
    const underOldName = { ...definition, name: previous };
    const last = lastSeen.get(previous);
    if (last && definitionHash(last) === definitionHash(underOldName)) return true;
    return hasVersionWithContent(underOldName);
  }

  return {
    fileRenamed(previous, name) {
      if (!isGone(previous) || !isNew(name)) return;
      // Renamed again before anybody approved: the history still is under the first name.
      const { approvedVersionId, renamedFrom } = getBinding(previous);
      if (approvedVersionId === null && renamedFrom !== null) {
        setRenamedFrom(previous, null);
        if (renamedFrom !== name && isGone(renamedFrom)) record(renamedFrom, name);
      } else if (hasHistory(previous)) {
        record(previous, name);
      }
    },

    filesChanged() {
      for (const { workflowName, renamedFrom } of listBindings()) {
        if (renamedFrom !== null && !isGone(renamedFrom)) setRenamedFrom(workflowName, null);
      }
      const candidates = [...store.values()].filter((definition) => isNew(definition.name));
      if (candidates.length > 0) {
        const old = vanished();
        for (const definition of candidates) {
          const index = old.findIndex((name) => hasContentOf(definition, name));
          if (index !== -1) record(old.splice(index, 1)[0]!, definition.name);
        }
      }
      for (const [name, definition] of store) lastSeen.set(name, definition);
    },
  };
}
