import { describe, expect, test } from "bun:test";
import { validateDag } from "./dagValidation";
import type { DagWorkflowDefinition } from "./schemas";
import { getFormWarnings } from "./workflowForms";

const workflow = (form: Record<string, unknown>, portalForm?: Record<string, unknown>) =>
  ({
    name: "wf",
    trigger: portalForm ? { type: "portal", portal: { form: portalForm } } : { type: "manual" },
    steps: { review: { type: "humanTask", title: "T", assignees: { users: ["joe"] }, form } },
    edges: [],
  }) as unknown as DagWorkflowDefinition;

const bad = { type: "object", properties: { items: { type: "object" } } };
const good = { type: "object", properties: { n: { type: "number" } } };

describe("workflow forms", () => {
  test("an invalid versioned form is an error, also in a single-step workflow", () => {
    const def = workflow({ version: 1, schema: bad });
    expect(validateDag(def)).toEqual([
      { code: "invalid_form", message: expect.stringContaining('Step "review": form.schema.properties.items') },
    ]);
    expect(getFormWarnings(def)).toEqual([]);
  });

  test("a plain JSON Schema stays valid and only gets warnings", () => {
    const def = workflow(bad, bad);
    expect(validateDag(def)).toEqual([]);
    expect(getFormWarnings(def).map((w) => [w.stepSlug, w.field])).toEqual([
      ["", "trigger.portal.form"],
      ["review", "form"],
    ]);
  });

  test("an invalid versioned portal form is an error", () => {
    const def = workflow({ version: 1, schema: good }, { version: 1, schema: bad });
    expect(validateDag(def)).toEqual([
      { code: "invalid_form", message: expect.stringContaining("trigger.portal.form.schema.properties.items") },
    ]);
  });

  test("valid forms in both notations are fine", () => {
    const def = workflow({ version: 1, schema: good }, good);
    expect(validateDag(def)).toEqual([]);
    expect(getFormWarnings(def)).toEqual([]);
  });
});
