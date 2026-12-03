import { describe, expect, test } from "bun:test";
import { findConnectionUsages } from "./connectionReferenceCheck";
import type { DagWorkflowDefinition } from "./schemas";

const wf = (name: string, steps: Record<string, unknown>) => ({ name, steps }) as unknown as DagWorkflowDefinition;

describe("findConnectionUsages", () => {
  test("finds steps whose connection field names the connection", () => {
    const definitions = [
      wf("a", { fetch: { type: "http-request", connection: "github" }, other: { type: "noop" } }),
      wf("b", { fetch: { type: "http-request", connection: "gitlab" } }),
      wf("c", { ask: { type: "agent", prompt: "use github" }, x: { type: "http-request", connection: "github" } }),
    ];
    expect(findConnectionUsages(definitions, "github")).toEqual([
      { workflow: "a", step: "fetch" },
      { workflow: "c", step: "x" },
    ]);
    expect(findConnectionUsages(definitions, "none")).toEqual([]);
  });
});
