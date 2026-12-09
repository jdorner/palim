import { describe, expect, test } from "bun:test";
import type { WebSocketMessage } from "../../../shared/websocket";
import { applyRunEvent, type RunState } from "./runDetail";

function state(): RunState {
  return {
    run: {
      runId: "r1",
      workflowName: "wf",
      status: "running",
      steps: [
        { slug: "a", type: "agent", status: "active", jobId: "j1" },
        { slug: "gate", type: "if", status: "waiting", jobId: "" },
      ],
    },
    chosenBranches: {},
  };
}

const ev = (message: Record<string, unknown>) => message as unknown as WebSocketMessage;

describe("applyRunEvent", () => {
  test("leaves the state untouched for another run or an unrelated event", () => {
    const s = state();
    expect(applyRunEvent(s, ev({ type: "workflow_step_completed", workflowRunId: "r2", stepSlug: "a" }))).toBe(s);
    expect(applyRunEvent(s, ev({ type: "workflow_reload" }))).toBe(s);
  });

  test("completes a step and records the branch a control-flow node chose", () => {
    const s = applyRunEvent(
      state(),
      ev({ type: "workflow_step_completed", workflowRunId: "r1", stepSlug: "gate", jobId: "r1", chosenBranch: "then" }),
    );
    expect(s.run.steps.find((x) => x.slug === "gate")?.status).toBe("completed");
    expect(s.chosenBranches).toEqual({ gate: "then" });
  });

  test("a waiting step makes the run wait, and its resume lets it run again", () => {
    const waiting = applyRunEvent(
      state(),
      ev({ type: "workflow_step_waiting", workflowRunId: "r1", stepSlug: "ok", event: "approve", inputSchema: null }),
    );
    expect(waiting.run.status).toBe("waiting-signal");
    expect(waiting.run.steps.find((x) => x.slug === "ok")).toMatchObject({ type: "waitFor", waitEvent: "approve" });
    const resumed = applyRunEvent(waiting, ev({ type: "workflow_step_resumed", workflowRunId: "r1", stepSlug: "ok" }));
    expect(resumed.run.status).toBe("running");
  });

  test("a failed run marks the failed step and settles the open ones dead", () => {
    const s = applyRunEvent(
      state(),
      ev({ type: "workflow_failed", workflowRunId: "r1", failedStep: "gate", error: "no path" }),
    );
    expect(s.run.status).toBe("failed");
    expect(s.run.steps.find((x) => x.slug === "gate")).toMatchObject({ status: "failed", error: "no path" });
    expect(s.run.steps.find((x) => x.slug === "a")?.status).toBe("dead");
  });
});
