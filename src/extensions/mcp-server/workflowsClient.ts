/**
 * Thin client for the workflows extension's HTTP routes (`/ext/workflows/*`).
 *
 * Every call carries the run-as user's bearer token, so the core route
 * authorization applies unchanged (starting a run needs `workflows:write`)
 * and the user becomes the owner of the runs it starts.
 *
 * @module
 */

import type { WorkflowApproval, WorkflowLoadError } from "@shared/workflows";

/** A failed call to a workflows route. */
export class WorkflowsApiError extends Error {
  /**
   * @param status - The HTTP status
   * @param message - The error message from the response body, or a generic one
   */
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "WorkflowsApiError";
  }
}

/** One workflow as returned by the list route (the fields the tools use). */
export interface WorkflowSummary {
  name: string;
  description?: string;
  group?: string;
  trigger: { type: string };
  /** How the workflow file compares with the version the user approved. */
  approval: Pick<WorkflowApproval, "state">;
  /** Whether the workflow may start on its own. */
  autoStart: boolean;
  stepCount: number;
  activeRuns: number;
  completedRuns: number;
  failedRuns: number;
}

/** One recent run as returned by the detail route. */
export interface RunSummary {
  runId: string;
  status: string;
  startedAt: number;
  completedAt?: number;
}

/** A workflow definition as returned by the detail route (the fields the tools use). */
export interface WorkflowDetail {
  name: string;
  description?: string;
  group?: string;
  approval: Pick<WorkflowApproval, "state">;
  autoStart: boolean;
  trigger: { type: string; outputSchema?: unknown };
  steps: Record<string, { type: string; description?: string }>;
  edges: { from: string; to: string; branch?: string }[];
  runs: RunSummary[];
  outputSchemas?: { trigger: unknown } | null;
}

/** One step of a run detail (the fields the tools use). */
export interface RunStep {
  slug: string;
  type: string;
  status: string;
  error?: string;
  waitEvent?: string;
  waitInputSchema?: Record<string, unknown> | null;
  result?: unknown;
}

/** A run detail as returned by `GET /runs/:runId?include=results`. */
export interface RunDetail {
  runId: string;
  workflowName: string;
  status: string;
  failureReason?: string;
  steps: RunStep[];
}

/** The workflows routes the MCP tools use. */
export interface WorkflowsClient {
  listWorkflows(): Promise<WorkflowSummary[]>;
  listLoadErrors(): Promise<WorkflowLoadError[]>;
  getWorkflow(name: string): Promise<WorkflowDetail>;
  startWorkflow(name: string, payload: unknown): Promise<{ workflowRunId: string }>;
  getRun(runId: string): Promise<RunDetail>;
  signalStep(runId: string, slug: string, payload: unknown): Promise<unknown>;
}

/**
 * Creates a client bound to one bearer token.
 *
 * @param baseUrl - The workflows route base, e.g. `http://localhost:3000/ext/workflows`
 * @param token - The run-as user's bearer token
 * @param fetchFn - Fetch implementation (injectable for tests)
 * @returns The {@link WorkflowsClient}
 */
export function createWorkflowsClient(baseUrl: string, token: string, fetchFn: typeof fetch = fetch): WorkflowsClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    if (!res.ok) {
      const record = data && typeof data === "object" ? (data as Record<string, unknown>) : {};
      const message = typeof record.error === "string" ? record.error : `Request failed (${res.status})`;
      const details = typeof record.details === "string" ? `: ${record.details}` : "";
      throw new WorkflowsApiError(res.status, `${message}${details}`);
    }
    return data as T;
  }

  const enc = encodeURIComponent;
  return {
    listWorkflows: () => call("GET", "/"),
    listLoadErrors: () => call("GET", "/meta/load-errors"),
    getWorkflow: (name) => call("GET", `/${enc(name)}`),
    startWorkflow: (name, payload) => call("POST", `/run/${enc(name)}`, payload ?? null),
    getRun: (runId) => call("GET", `/runs/${enc(runId)}?include=results`),
    signalStep: (runId, slug, payload) =>
      call("POST", `/runs/${enc(runId)}/steps/${enc(slug)}/signal`, payload ?? null),
  };
}
