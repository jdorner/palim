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

  test("checks the initial values of a portal form and of a task", () => {
    const schema = { type: "object", properties: { n: { type: "number" }, s: { type: "string" } } };
    const withInitial = (initial: Record<string, unknown>) => ({ version: 1, schema, initial });
    const messages = (def: DagWorkflowDefinition) => validateDag(def).map((e) => e.message);

    expect(validateDag(workflow(withInitial({ n: "{{steps.x.result}}", s: "fixed" }), withInitial({ n: 5 })))).toEqual(
      [],
    );
    expect(messages(workflow({ version: 1, schema }, withInitial({ s: "{{run.id}}" })))).toEqual([
      expect.stringContaining("trigger.portal.form.initial.s: templates are not available here"),
    ]);
    expect(messages(workflow(withInitial({ s: "{{env.HOME}}", n: "x" })))).toEqual([
      expect.stringContaining('form.initial.s: "env" cannot be used in a form'),
      expect.stringContaining('form.initial.n: "x" is not a valid value of this field'),
    ]);
  });

  test("checks the layout of a portal form and of a task", () => {
    const withLayout = (layout: unknown[]) => ({ version: 1, schema: good, layout });
    const messages = (def: DagWorkflowDefinition) => validateDag(def).map((e) => e.message);
    const task = withLayout([
      { type: "files", files: "{{trigger.payload.data.receipts}}" },
      { type: "table", rows: "{{steps.parse.result.data}}" },
      { type: "markdown", text: "Run {{run.id}}" },
    ]);
    expect(validateDag(workflow(task, withLayout([{ type: "table", rows: [{ a: 1 }] }])))).toEqual([]);

    expect(messages(workflow(withLayout([{ type: "notice", text: "{{secret.TOKEN}}" }])))).toEqual([
      expect.stringContaining('form.layout: "secret" cannot be used in a form'),
    ]);
    expect(
      messages(
        workflow(
          withLayout([]),
          withLayout([
            { type: "markdown", text: "Hi {{trigger.payload.x}}" },
            { type: "files", files: ["uploads/a.jpg"] },
          ]),
        ),
      ),
    ).toEqual([
      expect.stringContaining("trigger.portal.form.layout: templates are not available here"),
      expect.stringContaining("trigger.portal.form.layout: a files block is only available in a humanTask form"),
    ]);
  });

  test("valid forms in both notations are fine", () => {
    const def = workflow({ version: 1, schema: good }, good);
    expect(validateDag(def)).toEqual([]);
    expect(getFormWarnings(def)).toEqual([]);
  });
});
