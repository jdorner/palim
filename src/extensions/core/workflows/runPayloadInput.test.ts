import { describe, expect, test } from "bun:test";
import { asksForRunPayload, readsTriggerPayload } from "./runPayloadInput";
import type { DagWorkflowDefinition } from "./schemas";

function wf(
  steps: Record<string, unknown>,
  trigger: Record<string, unknown> = { type: "manual" },
): DagWorkflowDefinition {
  return { name: "wf", trigger, steps, edges: [] } as unknown as DagWorkflowDefinition;
}

describe("readsTriggerPayload", () => {
  test("a payload path in a custom step's config", () => {
    expect(readsTriggerPayload(wf({ notify: { type: "notify-ntfy", title: "{{trigger.payload.title}}" } }))).toBe(true);
  });

  test("a payload path nested in config objects and arrays", () => {
    const step = { type: "http-request", headers: { "X-Id": "{{trigger.payload.id}}" } };
    expect(readsTriggerPayload(wf({ call: step }))).toBe(true);
  });

  test("a payload path inside a function call", () => {
    const step = { type: "notify-ntfy", message: '{{pluck(trigger.payload.updates, "name")}}' };
    expect(readsTriggerPayload(wf({ notify: step }))).toBe(true);
  });

  test("the whole trigger counts, since it carries the payload", () => {
    expect(readsTriggerPayload(wf({ a: { type: "agent", prompt: "Data: {{toJson(trigger)}}" } }))).toBe(true);
    expect(readsTriggerPayload(wf({ a: { type: "agent", prompt: "{{trigger}}" } }))).toBe(true);
  });

  test("an agent prompt and an if condition", () => {
    expect(readsTriggerPayload(wf({ a: { type: "agent", prompt: "Summarize {{trigger.payload}}" } }))).toBe(true);
    const branch = { type: "if", condition: { ref: "{{trigger.payload.ok}}", operator: "eq", value: true } };
    expect(readsTriggerPayload(wf({ check: branch }))).toBe(true);
  });

  test("an iterator over a payload list", () => {
    expect(readsTriggerPayload(wf({ each: { type: "iterator", items: "{{trigger.payload.items}}" } }))).toBe(true);
  });

  test("no trigger reference", () => {
    const steps = {
      fetch: { type: "agent", prompt: "Fetch the news" },
      send: { type: "notify-ntfy", message: "{{steps.fetch.result}}" },
    };
    expect(readsTriggerPayload(wf(steps))).toBe(false);
  });

  test("text that only looks like a reference", () => {
    expect(readsTriggerPayload(wf({ a: { type: "agent", prompt: 'Write "trigger.payload" in plain text' } }))).toBe(
      false,
    );
    expect(readsTriggerPayload(wf({ a: { type: "notify-ntfy", message: '{{upper("trigger.payload")}}' } }))).toBe(
      false,
    );
    expect(readsTriggerPayload(wf({ a: { type: "notify-ntfy", message: "{{triggered.value}}" } }))).toBe(false);
  });
});

describe("asksForRunPayload", () => {
  test("a declared trigger outputSchema asks even when no step reads it", () => {
    expect(asksForRunPayload(wf({}, { type: "manual", outputSchema: { id: "string" } }))).toBe(true);
  });

  test("a step reading the payload asks without a declared schema", () => {
    const steps = { notify: { type: "notify-ntfy", message: "{{trigger.payload.updates}}" } };
    expect(asksForRunPayload(wf(steps, { type: "extension-update" }))).toBe(true);
  });

  test("neither: the run starts at once", () => {
    expect(asksForRunPayload(wf({ a: { type: "agent", prompt: "hi" } }, { type: "schedule", ref: "x" }))).toBe(false);
  });
});
