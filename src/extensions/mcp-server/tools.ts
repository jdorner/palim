/**
 * The MCP tools: definitions (name, description, Zod input shape) and their
 * handlers on top of the {@link WorkflowsClient}.
 *
 * Workflows outside the allow-list behave exactly like missing ones ("not
 * found"), for the workflow tools and for runs of such workflows alike.
 *
 * @module
 */

import type { WorkflowLoadError } from "@shared/workflows";
import { z } from "zod";
import type { RunDetail, RunStep, WorkflowsClient } from "./workflowsClient";
import { WorkflowsApiError } from "./workflowsClient";

/** Longest `waitSeconds` a `get_run` call may ask for. */
export const MAX_WAIT_SECONDS = 30;

/** Pause between run status polls while waiting. */
const POLL_INTERVAL_MS = 1000;

/** A tool definition: name, description, and Zod input schema (registered with `McpServer.registerTool`). */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: z.ZodObject;
}

/** The result of a tool call (MCP `CallToolResult` with text content). */
export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** What the tool handlers need. */
export interface ToolDeps {
  client: WorkflowsClient;
  /** Whether a workflow is exposed through MCP. */
  isAllowed: (workflowName: string) => boolean;
  /** Whether the allow-list exposes every workflow (then files without a readable name are listed too). */
  allowsAll: boolean;
  /** Budget, in characters of JSON, for the step results of one `get_run` reply. */
  maxResultChars: number;
  /** Builds the operator UI link of a run. */
  runUrl: (workflowName: string, runId: string) => string;
  /** Waits between polls (injectable for tests). */
  sleep?: (ms: number) => Promise<void>;
}

/** An error reported to the client as a tool error (`isError: true`). */
class ToolError extends Error {}

const nameProp = z.string().min(1).describe("Workflow name (from list_workflows)");
const runIdProp = z.string().min(1).describe("Run ID (from start_workflow or list_runs)");

/** The offered tools (workflows only). */
export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "list_workflows",
    description:
      "List the Palim workflows you can use: name, description, group, trigger type, whether it is approved and starts automatically (autoStart), and run counts. Only approved workflows can be started. Workflow files that are not loaded because they are invalid follow as entries with loaded: false, the file name, and the error; a version approved earlier keeps running until the file is fixed.",
    inputSchema: z.object({}),
  },
  {
    name: "get_workflow",
    description:
      'Show one workflow (approval "pending" means its file has changes that runs do not use yet): its steps and edges, the JSON Schema of the trigger payload it expects (payloadSchema, when known), and its recent runs.',
    inputSchema: z.object({ name: nameProp }),
  },
  {
    name: "start_workflow",
    description:
      "Start a run of the approved version of a workflow. The payload becomes the run's trigger payload ({{trigger.payload}}); see payloadSchema in get_workflow. Runs are asynchronous: use get_run with the returned runId to follow it.",
    inputSchema: z.object({
      name: nameProp,
      payload: z.unknown().optional().describe("Trigger payload (any JSON value, usually an object)"),
    }),
  },
  {
    name: "get_run",
    description: `Show a run: status (running, waiting-signal, completed, failed), failure reason, and each step's status. Step results are included for runs started through this server (start_workflow), not for runs started elsewhere. With waitSeconds (max ${MAX_WAIT_SECONDS}) it waits until the run is no longer running. Steps waiting for a signal show waitEvent and waitInputSchema; resume them with signal_run.`,
    inputSchema: z.object({
      runId: runIdProp,
      waitSeconds: z
        .number()
        .min(0)
        .max(MAX_WAIT_SECONDS)
        .optional()
        .describe("Wait up to this many seconds while the run is still running"),
    }),
  },
  {
    name: "list_runs",
    description: "List the recent runs (up to 20, newest first) of a workflow.",
    inputSchema: z.object({ name: nameProp }),
  },
  {
    name: "signal_run",
    description:
      "Resume a run step that waits for a signal (a waitFor step, shown as waiting-signal in get_run). The payload must match the step's waitInputSchema.",
    inputSchema: z.object({
      runId: runIdProp,
      step: z.string().min(1).describe("Slug of the waiting step"),
      payload: z.unknown().optional().describe("Signal payload (any JSON value)"),
    }),
  },
];

/**
 * Runs one tool call. Failures (unknown tool, bad arguments, workflow route
 * errors) become tool errors so the model can see and react to them.
 *
 * @param deps - Client, allow check, and limits
 * @param name - Tool name
 * @param args - Tool arguments
 * @returns The tool result
 */
export async function callTool(deps: ToolDeps, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  try {
    return json(await dispatch(deps, name, args));
  } catch (err) {
    if (err instanceof ToolError || err instanceof WorkflowsApiError) {
      return { content: [{ type: "text", text: err.message }], isError: true };
    }
    throw err;
  }
}

async function dispatch(deps: ToolDeps, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { client } = deps;
  switch (name) {
    case "list_workflows": {
      const [list, loadErrors] = await Promise.all([client.listWorkflows(), listLoadErrors(client)]);
      const loaded = list
        .filter((w) => deps.isAllowed(w.name))
        .map((w) => ({
          name: w.name,
          ...(w.description ? { description: w.description } : {}),
          ...(w.group ? { group: w.group } : {}),
          triggerType: w.trigger.type,
          approval: w.approval.state,
          autoStart: w.autoStart,
          stepCount: w.stepCount,
          runs: { active: w.activeRuns, completed: w.completedRuns, failed: w.failedRuns },
        }));
      const broken = loadErrors.filter((e) => loadErrorAllowed(deps, e)).map(describeLoadError);
      return [...loaded, ...broken];
    }

    case "get_workflow": {
      const wf = await client.getWorkflow(allowedName(deps, args));
      return {
        name: wf.name,
        ...(wf.description ? { description: wf.description } : {}),
        ...(wf.group ? { group: wf.group } : {}),
        approval: wf.approval.state,
        autoStart: wf.autoStart,
        triggerType: wf.trigger.type,
        payloadSchema: wf.outputSchemas?.trigger ?? null,
        steps: Object.entries(wf.steps).map(([slug, s]) => ({
          slug,
          type: s.type,
          ...(s.description ? { description: s.description } : {}),
        })),
        edges: wf.edges,
        recentRuns: wf.runs.map(runSummary),
      };
    }

    case "start_workflow": {
      const wfName = allowedName(deps, args);
      const { workflowRunId } = await client.startWorkflow(wfName, args.payload);
      return { runId: workflowRunId, workflow: wfName, status: "running", url: deps.runUrl(wfName, workflowRunId) };
    }

    case "get_run": {
      const runId = stringArg(args, "runId");
      const waitSeconds = Math.min(Math.max(Number(args.waitSeconds ?? 0) || 0, 0), MAX_WAIT_SECONDS);
      let run = await allowedRun(deps, runId);
      const deadline = Date.now() + waitSeconds * 1000;
      const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
      while (run.status === "running" && Date.now() < deadline) {
        await sleep(Math.min(POLL_INTERVAL_MS, Math.max(deadline - Date.now(), 0)));
        run = await allowedRun(deps, runId);
      }
      return describeRun(deps, run);
    }

    case "list_runs": {
      const wf = await client.getWorkflow(allowedName(deps, args));
      return wf.runs.map(runSummary);
    }

    case "signal_run": {
      const runId = stringArg(args, "runId");
      const step = stringArg(args, "step");
      await allowedRun(deps, runId);
      await client.signalStep(runId, step, args.payload);
      return { accepted: true, runId, step };
    }

    default:
      throw new ToolError(`Unknown tool: ${name}`);
  }
}

function json(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function stringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new ToolError(`Missing argument: ${key}`);
  return value;
}

/** Reads the `name` argument and refuses names outside the allow-list as not found. */
function allowedName(deps: ToolDeps, args: Record<string, unknown>): string {
  const name = stringArg(args, "name");
  if (!deps.isAllowed(name)) throw new ToolError("Workflow not found");
  return name;
}

/** Loads a run and refuses runs of workflows outside the allow-list as not found. */
async function allowedRun(deps: ToolDeps, runId: string): Promise<RunDetail> {
  const run = await deps.client.getRun(runId);
  if (!deps.isAllowed(run.workflowName)) throw new ToolError("Run not found");
  return run;
}

/**
 * Fetches the workflow files that are not loaded. A failure of the route
 * yields an empty list, so `list_workflows` keeps working.
 */
async function listLoadErrors(client: WorkflowsClient): Promise<WorkflowLoadError[]> {
  try {
    const errors = await client.listLoadErrors();
    return Array.isArray(errors) ? errors : [];
  } catch (err) {
    if (err instanceof WorkflowsApiError) return [];
    throw err;
  }
}

/**
 * Applies the allow-list to a load error: allowed when the name in the file or
 * the name it defined before the failed reload is allowed. A file without a
 * readable name is listed only when every workflow is allowed.
 */
function loadErrorAllowed(deps: ToolDeps, e: WorkflowLoadError): boolean {
  const names = [e.name, e.unloaded].filter((n): n is string => typeof n === "string" && n.length > 0);
  if (names.length === 0) return deps.allowsAll;
  return names.some((n) => deps.isAllowed(n));
}

function describeLoadError(e: WorkflowLoadError) {
  const name = e.name ?? e.unloaded;
  return {
    ...(name ? { name } : {}),
    loaded: false,
    file: e.file,
    error: e.error,
    ...(e.unloaded && e.unloaded !== name ? { unloaded: e.unloaded } : {}),
  };
}

function runSummary(r: { runId: string; status: string; startedAt: number; completedAt?: number }) {
  return {
    runId: r.runId,
    status: r.status,
    startedAt: new Date(r.startedAt).toISOString(),
    ...(r.completedAt ? { completedAt: new Date(r.completedAt).toISOString() } : {}),
  };
}

/** Shapes a run for the client and keeps the step results within the size budget. */
function describeRun(deps: ToolDeps, run: RunDetail) {
  let budget = deps.maxResultChars;
  const steps = run.steps.map((s: RunStep) => {
    const entry: Record<string, unknown> = { slug: s.slug, type: s.type, status: s.status };
    if (s.error) entry.error = s.error;
    if (s.waitEvent) {
      entry.waitEvent = s.waitEvent;
      entry.waitInputSchema = s.waitInputSchema ?? null;
    }
    if (s.result !== undefined) {
      const text = JSON.stringify(s.result) ?? "null";
      if (text.length <= budget) {
        entry.result = s.result;
        budget -= text.length;
      } else {
        entry.result = { truncated: true, size: text.length, preview: text.slice(0, Math.max(budget, 0)) };
        budget = 0;
      }
    }
    return entry;
  });
  return {
    runId: run.runId,
    workflow: run.workflowName,
    status: run.status,
    ...(run.failureReason ? { failureReason: run.failureReason } : {}),
    url: deps.runUrl(run.workflowName, run.runId),
    steps,
  };
}
