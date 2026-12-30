/**
 * Which version of a workflow a start uses.
 *
 * | Start                                      | Version                                   |
 * | ------------------------------------------ | ----------------------------------------- |
 * | trigger, other workflow, portal            | the approved one, if automatic starts are on |
 * | by hand (operator UI, API, MCP server)     | the approved one                          |
 * | by hand with `workingCopy` (chat agent)    | the file; a test run unless it is approved |
 *
 * A test run runs what nobody approved, so only who may approve may start one
 * (`workflows:manage`). Everyone else, and every agent in a workflow run, gets
 * the approved version instead.
 *
 * This module is the only place that decides it.
 *
 * @module
 */

import type { WorkflowLoadError } from "@shared/workflows";
import { getBinding, isAutoStartable, listBindings, type WorkflowBinding } from "./approvalStore";
import type { DagWorkflowDefinition } from "./schemas";
import { definitionHash, getVersionDefinition } from "./versionStore";
import { missingWorkflowMessage } from "./workflowFileIndex";

/** What a manual start executes, or why it is refused. */
export type ManualStart =
  | {
      ok: true;
      definition: DagWorkflowDefinition;
      /** Whether the definition is not approved, so the run gets no secrets or connections of the workflow. */
      testRun: boolean;
      /** Set when the file was asked for but differs, and the approved version runs because the caller may not test. */
      insteadOfFile?: true;
    }
  | { ok: false; reason: "not_found" | "not_approved" };

/** Why another workflow cannot start a workflow. */
export type StartBlocker = "not_approved" | "auto_start_off";

/** Picks the definition for each kind of start. */
export interface StartSelection {
  /**
   * The approved definitions of the workflows that may start on their own.
   *
   * @returns The definitions
   */
  autoStartable(): DagWorkflowDefinition[];
  /**
   * The definition an automatic start of a workflow uses.
   *
   * @param name - The workflow name
   * @returns The approved definition, or undefined when the workflow may not start on its own
   */
  forAutoStart(name: string): DagWorkflowDefinition | undefined;
  /**
   * Resolves a workflow another workflow or an extension asked to start.
   *
   * @param name - The workflow name
   * @returns The approved definition
   * @throws {Error} When the workflow does not exist, is not approved, or its automatic starts are off
   */
  forDispatch(name: string): DagWorkflowDefinition;
  /**
   * Resolves a start by hand.
   *
   * @param name - The workflow name
   * @param workingCopy - Whether to run the file instead of the approved version
   * @param mayTest - Whether the caller may start test runs (holds `workflows:manage`)
   * @returns The definition to run, or why there is none
   */
  forManualStart(name: string, workingCopy: boolean, mayTest: boolean): ManualStart;
  /**
   * Tells why a loaded workflow cannot be started by another workflow.
   *
   * @param name - The workflow name
   * @returns The reason, or undefined when it can be started or is not loaded
   */
  blockerOf(name: string): StartBlocker | undefined;
}

/**
 * Creates the selection over the live workflow store.
 *
 * @param store - The loaded workflow files, keyed by workflow name
 * @param loadErrorFor - Why the file of a workflow is not loaded, if it exists but is invalid
 * @returns The selection
 */
export function createStartSelection(
  store: ReadonlyMap<string, DagWorkflowDefinition>,
  loadErrorFor: (name: string) => WorkflowLoadError | undefined,
): StartSelection {
  /**
   * The approved definition of a workflow whose file still exists. While the
   * file is invalid the approved version keeps running; once it is gone,
   * nothing starts any more.
   */
  function approved(binding: WorkflowBinding): DagWorkflowDefinition | undefined {
    const { workflowName, approvedVersionId } = binding;
    if (approvedVersionId === null) return undefined;
    if (!store.has(workflowName) && !loadErrorFor(workflowName)) return undefined;
    return getVersionDefinition(approvedVersionId);
  }

  const forAutoStart = (binding: WorkflowBinding) => (isAutoStartable(binding) ? approved(binding) : undefined);

  function blockerOf(name: string): StartBlocker | undefined {
    if (!store.has(name)) return undefined;
    const binding = getBinding(name);
    if (binding.approvedVersionId === null) return "not_approved";
    return binding.autoStart ? undefined : "auto_start_off";
  }

  return {
    autoStartable: () => listBindings().flatMap((binding) => forAutoStart(binding) ?? []),
    forAutoStart: (name) => forAutoStart(getBinding(name)),
    blockerOf,

    forDispatch(name) {
      const definition = forAutoStart(getBinding(name));
      if (definition) return definition;
      const blocker = blockerOf(name);
      if (blocker === "not_approved") throw new Error(`Workflow is not approved: ${name}`);
      if (blocker === "auto_start_off") throw new Error(`Automatic starts are off for workflow: ${name}`);
      throw new Error(missingWorkflowMessage(name, loadErrorFor(name)));
    },

    forManualStart(name, workingCopy, mayTest) {
      const definition = approved(getBinding(name));
      const file = store.get(name);
      if (workingCopy) {
        if (!file) return { ok: false, reason: "not_found" };
        const isApproved = definition !== undefined && definitionHash(definition) === definitionHash(file);
        if (isApproved) return { ok: true, definition, testRun: false };
        if (mayTest) return { ok: true, definition: file, testRun: true };
        if (definition) return { ok: true, definition, testRun: false, insteadOfFile: true };
      }
      if (definition) return { ok: true, definition, testRun: false };
      return { ok: false, reason: file ? "not_approved" : "not_found" };
    },
  };
}
