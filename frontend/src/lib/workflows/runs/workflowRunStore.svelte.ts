/**
 * Central workflow WebSocket event store. Processes all workflow-related
 * WebSocket events globally so real-time updates work regardless of which
 * page is mounted (same pattern as chatStreamStore).
 *
 * Pages subscribe to specific events via callbacks or read reactive state.
 */

import type { WebSocketMessage } from "$shared/websocket";
import { forgetWorkflowFetches } from "../workflowFetch";
import { applyRunEvent, type RunDetail } from "./runDetail";

export type { RunDetail, RunStep } from "./runDetail";

/** Callback signature for workflow event subscribers. */
export type WorkflowEventHandler = (message: WorkflowEvent) => void;

/** Subset of WebSocketMessage types relevant to workflows. */
export type WorkflowEvent = Extract<
  WebSocketMessage,
  | { type: "workflow_started" }
  | { type: "workflow_step_started" }
  | { type: "workflow_step_completed" }
  | { type: "workflow_step_dead" }
  | { type: "workflow_step_failed" }
  | { type: "workflow_step_waiting" }
  | { type: "workflow_step_resumed" }
  | { type: "workflow_completed" }
  | { type: "workflow_failed" }
  | { type: "workflow_run_removed" }
  | { type: "workflow_reload" }
  | { type: "workflow_deleted" }
>;

/**
 * Reactive workflow store exposed as a Svelte 5 class with `$state` fields.
 * A single module-level instance (`workflowStore`) is exported for global use.
 */
class WorkflowStore {
  // -------------------------------------------------------------------------
  // Run page state (reactive, for WorkflowRunPage)
  // -------------------------------------------------------------------------

  /** The currently tracked run (set by the page when it mounts). */
  run = $state<RunDetail | null>(null);
  /** The run ID being observed (set by the page). */
  activeRunId = $state<string | null>(null);
  /**
   * Tracks which branch was chosen for each control flow step (if/case).
   * Keyed by step slug, value is the branch label (e.g. "then", "else", path key).
   */
  chosenBranches = $state<Record<string, string>>({});

  // -------------------------------------------------------------------------
  // Event subscribers (for WorkflowsPage, WorkflowDetailPage, etc.)
  // -------------------------------------------------------------------------

  private subscribers = new Set<WorkflowEventHandler>();

  /**
   * Events for the active run received while its detail is (re)loading.
   * Replayed onto the fetched snapshot so changes between the server's
   * snapshot and {@link track} are not lost.
   */
  private pending: WebSocketMessage[] = [];
  /** Whether a detail request for the active run is in flight (see {@link prepare}). */
  private buffering = false;

  /**
   * Subscribe to workflow events. Returns an unsubscribe function.
   * @param handler - Callback invoked for each workflow WebSocket event.
   * @returns Unsubscribe function.
   */
  subscribe(handler: WorkflowEventHandler): () => void {
    this.subscribers.add(handler);
    return () => {
      this.subscribers.delete(handler);
    };
  }

  // -------------------------------------------------------------------------
  // Run page methods
  // -------------------------------------------------------------------------

  /**
   * Starts buffering events for a run whose detail is about to be (re)fetched.
   * Called by WorkflowRunPage before the request; {@link track} replays them.
   * A run already shown keeps updating live in the meantime.
   * @param runId - The run ID that will be tracked.
   */
  prepare(runId: string): void {
    if (this.activeRunId !== runId) this.run = null;
    this.activeRunId = runId;
    this.pending = [];
    this.buffering = true;
  }

  /**
   * Sets the active run to observe. Called by WorkflowRunPage after fetching
   * run data; events buffered since {@link prepare} are applied on top.
   * @param runId - The run ID to track events for.
   * @param detail - The initial run detail from the API.
   */
  track(runId: string, detail: RunDetail): void {
    const buffered = this.activeRunId === runId ? this.pending : [];
    this.pending = [];
    this.buffering = false;
    this.activeRunId = runId;
    this.run = detail;
    this.chosenBranches = detail.chosenBranches ?? {};
    for (const message of buffered) this.updateRunState(message);
  }

  /** Clears the tracked run (called when the page unmounts). */
  untrack(): void {
    this.activeRunId = null;
    this.run = null;
    this.chosenBranches = {};
    this.pending = [];
    this.buffering = false;
  }

  // -------------------------------------------------------------------------
  // Central event handler (called from App.svelte)
  // -------------------------------------------------------------------------

  /**
   * Processes an incoming workflow WebSocket event. Called by the global WS
   * handler in App.svelte for all workflow_* message types.
   * @param message - The WebSocket message.
   */
  handleEvent(message: WebSocketMessage): void {
    // Update reactive run state for WorkflowRunPage, buffering while its detail loads
    if (this.buffering && "workflowRunId" in message && message.workflowRunId === this.activeRunId) {
      this.pending.push(message);
    }
    if (this.run && this.activeRunId) {
      this.updateRunState(message);
    }

    // Before the subscribers reload: a request in flight may predate the change.
    if (message.type === "workflow_reload") forgetWorkflowFetches();
    else if (message.type === "workflow_deleted") forgetWorkflowFetches(message.workflowName);

    // Notify subscribers (WorkflowsPage, WorkflowDetailPage)
    for (const handler of this.subscribers) {
      try {
        handler(message as WorkflowEvent);
      } catch {
        /* ignore subscriber errors */
      }
    }
  }

  /**
   * Updates the reactive run state based on the incoming event.
   * @param message - The WebSocket message.
   */
  private updateRunState(message: WebSocketMessage): void {
    if (!this.run) return;
    const state = { run: this.run, chosenBranches: this.chosenBranches };
    const next = applyRunEvent(state, message);
    if (next === state) return;
    this.run = next.run;
    this.chosenBranches = next.chosenBranches;
  }
}

/** Singleton workflow store instance. */
export const workflowStore = new WorkflowStore();
