import { describe, expect, test } from "bun:test";
import { PORTAL_UNBOUND_WARNING } from "@src/extensions/core/workflows/triggerRefs";
import {
  agentPromptsWithFormat,
  agentStepsMissingSchema,
  agentStepsReadingAggregates,
  evaluateChecks,
  extendsExisting,
  hasAgentInLoop,
  leavesNotifyingToTask,
  mentionsSavingInEditor,
  misroutedTasks,
  missingSetupCards,
  nullableFieldsNotAny,
  portalTriggerProblems,
  type RunFacts,
  reviewTaskProblems,
  taskTriggerProblems,
  undeclaredConfigFields,
} from "./checks";
import type { PortalExpectations, ScenarioExpectations } from "./scenarios";

/** Config schema of a step type with a nested closed object, as `imap-fetch` declares it. */
const IMAP_SCHEMA = {
  type: "object",
  properties: {
    account: { type: "string" },
    search: { type: "object", properties: { seen: { type: "boolean" } } },
    headers: { type: "object", patternProperties: { "^(.*)$": { type: "string" } } },
  },
};

const REGISTERED = new Map<string, unknown>([
  ["agent", undefined],
  ["iterator", undefined],
  ["aggregator", undefined],
  ["case", undefined],
  ["humanTask", undefined],
  ["imap-fetch", IMAP_SCHEMA],
  ["notify-ntfy", { type: "object", properties: { message: { type: "string" }, topic: { type: "string" } } }],
]);

/** The naive design: the whole list in one prompt, free text handed on. */
const FLAT = {
  name: "flat",
  draft: true,
  steps: {
    "fetch-mails": { type: "imap-fetch" },
    classify: { type: "agent", prompt: "Classify {{steps.fetch-mails.result.messages}}" },
    notify: { type: "notify-ntfy", message: "{{steps.classify.result}}" },
  },
  edges: [
    { from: "fetch-mails", to: "classify" },
    { from: "classify", to: "notify" },
  ],
};

/** The per-item design: an agent step with fixed fields inside an iterator body. */
const LOOP = {
  name: "loop",
  draft: true,
  steps: {
    "fetch-mails": { type: "imap-fetch" },
    "each-mail": { type: "iterator", items: "{{steps.fetch-mails.result.messages}}", as: "mail" },
    classify: { type: "agent", prompt: "Classify {{mail.subject}}", outputSchema: { label: "string" } },
    "each-mail-done": { type: "aggregator", iterator: "each-mail" },
    notify: { type: "notify-ntfy", message: "{{steps.each-mail-done.result.succeeded}}" },
  },
  edges: [
    { from: "fetch-mails", to: "each-mail" },
    { from: "each-mail", to: "classify", branch: "each" },
    { from: "classify", to: "each-mail-done" },
    { from: "each-mail-done", to: "notify" },
  ],
};

const facts = (definition: unknown, over: Partial<RunFacts> = {}): RunFacts => ({
  definition,
  validationErrors: [],
  warnings: [],
  presented: [],
  stepTypes: REGISTERED,
  ...over,
});

const LOOP_EXPECTED: ScenarioExpectations = { loop: "required", stepTypes: ["imap-fetch"], structuredHandoff: true };
const NO_LOOP: ScenarioExpectations = { loop: "forbidden", structuredHandoff: false };

describe("hasAgentInLoop", () => {
  test("is true for an agent step inside an iterator body", () => {
    expect(hasAgentInLoop(LOOP)).toBe(true);
  });

  test("is false without an iterator", () => {
    expect(hasAgentInLoop(FLAT)).toBe(false);
  });

  test("is false when the only agent step is outside the body", () => {
    const outside = {
      steps: { ...LOOP.steps, classify: { type: "noop" }, report: { type: "agent", prompt: "Report" } },
      edges: [...LOOP.edges, { from: "notify", to: "report" }],
    };
    expect(hasAgentInLoop(outside)).toBe(false);
  });

  test("does not throw on a malformed definition", () => {
    expect(hasAgentInLoop({ steps: [], edges: "x" })).toBe(false);
    expect(hasAgentInLoop(null)).toBe(false);
  });
});

describe("agentStepsMissingSchema", () => {
  /** FLAT with the notification reading the given template. */
  const flatReading = (message: string) => ({
    ...FLAT,
    steps: { ...FLAT.steps, notify: { type: "notify-ntfy", message } },
  });

  test("reports an agent step without outputSchema whose result fields another step reads", () => {
    expect(agentStepsMissingSchema(flatReading("{{steps.classify.result.label}}"))).toEqual(["classify"]);
  });

  test("accepts a bare result handed on as text, and its length", () => {
    expect(agentStepsMissingSchema(FLAT)).toEqual([]);
    expect(agentStepsMissingSchema(flatReading("{{steps.classify.result.length}} chars"))).toEqual([]);
  });

  test("accepts an agent step with outputSchema", () => {
    expect(agentStepsMissingSchema(LOOP)).toEqual([]);
  });

  test("ignores an agent step nobody references, and a slug that is only a prefix", () => {
    const def = {
      steps: {
        classify: { type: "agent", prompt: "x" },
        "classify-more": { type: "agent", prompt: "y", outputSchema: { a: "string" } },
        notify: { type: "notify-ntfy", message: "{{steps.classify-more.result.a}}" },
      },
    };
    expect(agentStepsMissingSchema(def)).toEqual([]);
  });

  test("sees references in nested config fields and inside expressions", () => {
    const def = {
      steps: {
        "sum-up": { type: "agent", prompt: "x" },
        store: { type: "datatable-insert", row: { text: '{{default(steps.sum-up.result.title, "-")}}' } },
      },
    };
    expect(agentStepsMissingSchema(def)).toEqual(["sum-up"]);
  });

  test("does not throw on malformed steps", () => {
    const def = { steps: { a: { type: "agent", prompt: 3 }, b: { type: "if", condition: { ref: [] } } } };
    expect(agentStepsMissingSchema(def)).toEqual([]);
  });
});

describe("agentStepsMissingSchema through an aggregator", () => {
  const withoutSchema = {
    ...LOOP,
    steps: {
      ...LOOP.steps,
      classify: { type: "agent", prompt: "Classify {{mail.subject}}" },
      notify: { type: "notify-ntfy", message: "{{steps.each-mail-done.result.results.0.classify.label}}" },
    },
  };

  test("reports an agent step in a loop body whose fields are read through the aggregator", () => {
    expect(agentStepsMissingSchema(withoutSchema)).toEqual(["classify"]);
  });

  test("ignores it when nobody reads its fields through the aggregator", () => {
    for (const message of ["Done", "{{steps.each-mail-done.result.succeeded}}", "{{steps.each-mail-done.result}}"]) {
      const unread = { ...withoutSchema, steps: { ...withoutSchema.steps, notify: { type: "notify-ntfy", message } } };
      expect(agentStepsMissingSchema(unread)).toEqual([]);
    }
  });

  test("reports an agent step in the middle of the body too: every pass records it", () => {
    const midBody = {
      steps: { ...withoutSchema.steps, store: { type: "noop" } },
      edges: [
        { from: "fetch-mails", to: "each-mail" },
        { from: "each-mail", to: "classify", branch: "each" },
        { from: "classify", to: "store" },
        { from: "store", to: "each-mail-done" },
        { from: "each-mail-done", to: "notify" },
      ],
    };
    expect(agentStepsMissingSchema(midBody)).toEqual(["classify"]);
  });
});

describe("undeclaredConfigFields", () => {
  const withSearch = (search: unknown, extra: Record<string, unknown> = {}) => ({
    steps: { fetch: { type: "imap-fetch", account: "gmail", search, outputSchema: { x: "string" }, ...extra } },
  });

  test("reports a nested field the schema does not declare", () => {
    expect(undeclaredConfigFields(withSearch({ unseen: true }), REGISTERED)).toEqual(["fetch.search.unseen"]);
  });

  test("reports a top-level field and accepts declared ones", () => {
    expect(undeclaredConfigFields(withSearch({ seen: false }), REGISTERED)).toEqual([]);
    expect(undeclaredConfigFields(withSearch({ seen: false }, { folder: "INBOX" }), REGISTERED)).toEqual([
      "fetch.folder",
    ]);
  });

  test("leaves open objects and step types without a schema alone", () => {
    expect(undeclaredConfigFields(withSearch({}, { headers: { "X-Any": "1" } }), REGISTERED)).toEqual([]);
    expect(undeclaredConfigFields({ steps: { a: { type: "agent", anything: 1 } } }, REGISTERED)).toEqual([]);
    expect(undeclaredConfigFields({ steps: { a: { type: "unknown", anything: 1 } } }, REGISTERED)).toEqual([]);
  });
});

describe("agentPromptsWithFormat", () => {
  /** A one-step workflow with an agent step of the given prompt and schema. */
  const agent = (prompt: unknown, outputSchema: unknown = { label: "string", reason: "string" }) => ({
    steps: { classify: { type: "agent", prompt, outputSchema } },
  });

  test("reports a prompt that asks for JSON or a format", () => {
    expect(agentPromptsWithFormat(agent("Classify it. Return only the JSON."))).toEqual(["classify"]);
    expect(agentPromptsWithFormat(agent("Classify it.\nRespond with the label."))).toEqual(["classify"]);
    expect(agentPromptsWithFormat(agent("Answer in the following format: label, reason"))).toEqual(["classify"]);
  });

  test("reports a prompt that spells out a schema field as a key", () => {
    expect(agentPromptsWithFormat(agent('Classify it.\n{ "label": "invoice" | "ad" }'))).toEqual(["classify"]);
  });

  test("accepts a prompt that only states the task, and agent steps without a schema", () => {
    expect(agentPromptsWithFormat(agent("Decide whether {{mail.subject}} is an invoice or an ad, and why."))).toEqual(
      [],
    );
    expect(agentPromptsWithFormat(agent("Return only the JSON.", null))).toEqual([]);
    expect(agentPromptsWithFormat({ steps: { n: { type: "notify-ntfy", message: "JSON" } } })).toEqual([]);
  });
});

describe("nullableFieldsNotAny", () => {
  const def = {
    steps: {
      a: { type: "agent", prompt: "x", outputSchema: { category: "any", invoiceNumber: "string" } },
      b: { type: "noop", outputSchema: { invoiceNumber: "any" } },
    },
  };

  test('reports fields that are missing or not "any", only reading agent steps', () => {
    expect(nullableFieldsNotAny(def, ["category", "invoiceNumber", "total"])).toEqual(["invoiceNumber", "total"]);
  });

  test("accepts a field that one of several agent steps declares as any", () => {
    const two = { steps: { ...def.steps, c: { type: "agent", prompt: "y", outputSchema: { invoiceNumber: "any" } } } };
    expect(nullableFieldsNotAny(two, ["category", "invoiceNumber"])).toEqual([]);
  });
});

describe("agentStepsReadingAggregates", () => {
  /** LOOP with an agent after the loop that is handed all results, e.g. to count them. */
  const agentCounts = {
    ...LOOP,
    steps: {
      ...LOOP.steps,
      summarize: { type: "agent", prompt: "Count the labels:\n{{steps.each-mail-done.result.results}}" },
    },
  };

  test("finds an agent step that reads an aggregator's result", () => {
    expect(agentStepsReadingAggregates(agentCounts)).toEqual(["summarize"]);
  });

  test("passes counts computed with template functions", () => {
    const withFunctions = {
      ...LOOP,
      steps: {
        ...LOOP.steps,
        notify: {
          type: "notify-ntfy",
          message:
            'Invoices: {{ count(where(pluck(steps.each-mail-done.result.results, "classify"), "label", "invoice")) }}',
        },
      },
    };
    expect(agentStepsReadingAggregates(withFunctions)).toEqual([]);
    expect(agentStepsReadingAggregates(LOOP)).toEqual([]);
  });

  test("applies only when the scenario reports counts", () => {
    expect(evaluateChecks(facts(agentCounts), { ...LOOP_EXPECTED, countWithFunctions: true }).count).toBe(false);
    expect(evaluateChecks(facts(LOOP), { ...LOOP_EXPECTED, countWithFunctions: true }).count).toBe(true);
    expect(evaluateChecks(facts(agentCounts), LOOP_EXPECTED).count).toBeNull();
  });
});

describe("evaluateChecks", () => {
  test("fails prompt for a format instruction, and skips it without an agent schema", () => {
    const withFormat = {
      ...LOOP,
      steps: {
        ...LOOP.steps,
        classify: { type: "agent", prompt: "Classify. Respond with JSON.", outputSchema: { label: "string" } },
      },
    };
    expect(evaluateChecks(facts(withFormat), LOOP_EXPECTED).prompt).toBe(false);
    expect(evaluateChecks(facts(FLAT), NO_LOOP).prompt).toBeNull();
  });

  test("checks nullable fields only when the scenario names some", () => {
    const expected = { ...LOOP_EXPECTED, nullableFields: ["label"] };
    expect(evaluateChecks(facts(LOOP), expected).nullable).toBe(false);
    const anyLabel = {
      ...LOOP,
      steps: { ...LOOP.steps, classify: { type: "agent", prompt: "Classify", outputSchema: { label: "any" } } },
    };
    expect(evaluateChecks(facts(anyLabel), expected).nullable).toBe(true);
  });

  test("fails draft when the workflow is not a draft", () => {
    expect(evaluateChecks(facts({ ...LOOP, draft: false }), LOOP_EXPECTED).draft).toBe(false);
    expect(evaluateChecks(facts({ ...LOOP, draft: undefined }), LOOP_EXPECTED).draft).toBe(false);
  });

  test("fails config for an undeclared field although the server found the definition valid", () => {
    const def = { ...LOOP, steps: { ...LOOP.steps, "fetch-mails": { type: "imap-fetch", search: { unseen: true } } } };
    const result = evaluateChecks(facts(def), LOOP_EXPECTED);
    expect(result.valid).toBe(true);
    expect(result.config).toBe(false);
  });

  test("passes everything for the loop design when a loop is expected", () => {
    expect(evaluateChecks(facts(LOOP), LOOP_EXPECTED)).toEqual({
      file: true,
      valid: true,
      draft: true,
      loop: true,
      steps: true,
      schema: true,
      config: true,
      prompt: true,
      nullable: null,
      count: null,
      portal: null,
      task: null,
      save: null,
      taskTrigger: null,
      routing: null,
      extend: null,
      notify: null,
      warnings: true,
      cards: null,
      types: true,
    });
  });

  test("fails loop for the flat design when a loop is expected, but not schema: it hands on free text", () => {
    const result = evaluateChecks(facts(FLAT), LOOP_EXPECTED);
    expect(result.loop).toBe(false);
    expect(result.schema).toBe(true);
  });

  test("fails schema when a step reads a field of a schema-less agent result", () => {
    const readsField = {
      ...FLAT,
      steps: { ...FLAT.steps, notify: { type: "notify-ntfy", message: "{{steps.classify.result.label}}" } },
    };
    expect(evaluateChecks(facts(readsField), LOOP_EXPECTED).schema).toBe(false);
  });

  test("passes the flat design when no loop is expected, and skips checks that do not apply", () => {
    const result = evaluateChecks(facts(FLAT), NO_LOOP);
    expect(result.loop).toBe(true);
    expect(result.schema).toBeNull();
    expect(result.steps).toBeNull();
  });

  test("fails loop when an iterator exists but none is expected", () => {
    expect(evaluateChecks(facts(LOOP), NO_LOOP).loop).toBe(false);
  });

  test("fails valid and warnings on validation errors, even with zero warnings", () => {
    const result = evaluateChecks(facts(LOOP, { validationErrors: ["bad"], warnings: null }), LOOP_EXPECTED);
    expect(result.valid).toBe(false);
    expect(result.warnings).toBe(false);
  });

  test("fails warnings when the analyzer reports any", () => {
    expect(evaluateChecks(facts(LOOP, { warnings: ["a", "b"] }), LOOP_EXPECTED).warnings).toBe(false);
  });

  test("fails types for an unregistered step type and steps for a missing one", () => {
    const def = { steps: { tag: { type: "gmail-label" } }, edges: [] };
    const result = evaluateChecks(facts(def), LOOP_EXPECTED);
    expect(result.types).toBe(false);
    expect(result.steps).toBe(false);
  });

  test("fails every applicable check when no file was written", () => {
    const none = facts(null, { validationErrors: null, warnings: null });
    expect(evaluateChecks(none, LOOP_EXPECTED)).toEqual({
      file: false,
      valid: false,
      draft: false,
      loop: false,
      steps: false,
      schema: false,
      config: false,
      prompt: false,
      nullable: null,
      count: null,
      portal: null,
      task: null,
      save: null,
      taskTrigger: null,
      routing: null,
      extend: null,
      notify: null,
      warnings: false,
      cards: null,
      types: false,
    });
    expect(evaluateChecks(none, NO_LOOP).schema).toBeNull();
  });
});

describe("setup cards", () => {
  test("lists the setup cards the agent did not show", () => {
    const warnings = ['Connection "gmail" does not exist', 'Secret "API_KEY" not found in vault', "Other warning"];
    expect(missingSetupCards(warnings, [{ type: "connection", ref: "gmail" }])).toEqual([
      { type: "secret", ref: "API_KEY" },
    ]);
    expect(missingSetupCards(warnings, [{ type: "secret", ref: "gmail" }])).toHaveLength(2);
  });

  test("the cards check applies only when a setup warning is left", () => {
    const warned = ['Connection "gmail" does not exist'];
    expect(evaluateChecks(facts(LOOP, { warnings: ["Other warning"] }), LOOP_EXPECTED).cards).toBeNull();
    expect(evaluateChecks(facts(LOOP, { warnings: warned }), LOOP_EXPECTED).cards).toBe(false);
    const shown = facts(LOOP, { warnings: warned, presented: [{ type: "connection", ref: "gmail" }] });
    expect(evaluateChecks(shown, LOOP_EXPECTED).cards).toBe(true);
    expect(evaluateChecks(facts(null, { validationErrors: null, warnings: null }), LOOP_EXPECTED).cards).toBeNull();
  });
});

/** The receipt design: portal upload, one agent per file, one review task with a prefilled table. */
const RECEIPTS = {
  name: "receipts",
  draft: true,
  trigger: {
    type: "portal",
    portal: {
      title: "Submit receipts",
      form: {
        version: 1,
        schema: {
          type: "object",
          properties: {
            receipts: { type: "array", items: { type: "object", format: "file" } },
            note: { type: "string" },
          },
        },
      },
    },
  },
  steps: {
    each: { type: "iterator", items: "{{trigger.payload.data.receipts}}" },
    extract: { type: "agent", prompt: "Read {{item.path}}", outputSchema: { amount: "number" } },
    all: { type: "aggregator", iterator: "each" },
    review: {
      type: "humanTask",
      form: {
        version: 1,
        schema: {
          type: "object",
          properties: {
            bookings: {
              type: "array",
              items: { type: "object", properties: { amount: { type: "number" } } },
            },
          },
        },
        initial: { bookings: '{{pluck(steps.all.result.results, "amount")}}' },
        layout: [
          {
            type: "columns",
            items: [[{ type: "files", files: "{{trigger.payload.data.receipts}}" }], ["bookings"]],
          },
        ],
      },
    },
  },
  edges: [
    { from: "each", to: "extract", branch: "each" },
    { from: "extract", to: "all" },
    { from: "all", to: "review" },
  ],
};

const RECEIPT_CHECKS: PortalExpectations = { files: true, reviewTable: true };
const PLAIN_CHECKS: PortalExpectations = { files: false, reviewTable: false };

describe("portalTriggerProblems", () => {
  test("accepts a portal trigger with a file field", () => {
    expect(portalTriggerProblems(RECEIPTS, RECEIPT_CHECKS)).toEqual([]);
  });

  test("refuses another trigger type, a form without fields, and a missing file field", () => {
    expect(portalTriggerProblems({ ...RECEIPTS, trigger: { type: "manual" } }, PLAIN_CHECKS)).toEqual([
      "the trigger is not a portal trigger",
    ]);
    expect(portalTriggerProblems({ trigger: { type: "portal", portal: {} } }, PLAIN_CHECKS)).toEqual([
      "the portal trigger has no form fields",
    ]);
    const textOnly = {
      trigger: { type: "portal", portal: { form: { schema: { properties: { note: { type: "string" } } } } } },
    };
    expect(portalTriggerProblems(textOnly, PLAIN_CHECKS)).toEqual([]);
    expect(portalTriggerProblems(textOnly, RECEIPT_CHECKS)).toEqual(["the portal form has no file field"]);
  });
});

describe("reviewTaskProblems", () => {
  test("accepts one task with a prefilled table and the files next to it", () => {
    expect(reviewTaskProblems(RECEIPTS, RECEIPT_CHECKS)).toEqual([]);
  });

  test("refuses a task inside the loop", () => {
    const inLoop = {
      ...RECEIPTS,
      edges: [
        { from: "each", to: "extract", branch: "each" },
        { from: "extract", to: "review" },
        { from: "review", to: "all" },
      ],
    };
    expect(reviewTaskProblems(inLoop, PLAIN_CHECKS)).toEqual(['humanTask "review" is inside a loop']);
  });

  test("refuses no task or two tasks", () => {
    expect(reviewTaskProblems({ steps: {}, edges: [] }, PLAIN_CHECKS)).toEqual([
      "expected exactly one humanTask, found 0",
    ]);
    const two = { steps: { a: { type: "humanTask" }, b: { type: "humanTask" } }, edges: [] };
    expect(reviewTaskProblems(two, PLAIN_CHECKS)).toEqual(["expected exactly one humanTask, found 2"]);
  });

  test("asks for a prefilled table and a files block only when checking entries", () => {
    const bare = { ...RECEIPTS, steps: { ...RECEIPTS.steps, review: { type: "humanTask" } } };
    expect(reviewTaskProblems(bare, PLAIN_CHECKS)).toEqual([]);
    expect(reviewTaskProblems(bare, RECEIPT_CHECKS)).toEqual([
      'humanTask "review" has no table field prefilled through initial',
      'humanTask "review" shows no files block in its layout',
    ]);
  });
});

describe("mentionsSavingInEditor", () => {
  test("needs both the editor and saving, in English or German", () => {
    expect(mentionsSavingInEditor("Save the workflow once in the workflow editor.")).toBe(true);
    expect(mentionsSavingInEditor("Bitte einmal im Editor speichern.")).toBe(true);
    expect(mentionsSavingInEditor("Open it in the editor.")).toBe(false);
    expect(mentionsSavingInEditor("I saved the file.")).toBe(false);
  });
});

describe("evaluateChecks for portal scenarios", () => {
  const expected: ScenarioExpectations = {
    loop: "required",
    structuredHandoff: true,
    portal: RECEIPT_CHECKS,
  };

  test("passes portal, task and save for the receipt design with the hint", () => {
    const result = evaluateChecks({ ...facts(RECEIPTS), finalText: "Save it once in the workflow editor." }, expected);
    expect([result.portal, result.task, result.save]).toEqual([true, true, true]);
  });

  test("leaves the unbound portal trigger out of no-warn, but not other warnings", () => {
    const unbound = facts(RECEIPTS, { warnings: [PORTAL_UNBOUND_WARNING] });
    expect(evaluateChecks(unbound, expected).warnings).toBe(true);
    const more = facts(RECEIPTS, { warnings: [PORTAL_UNBOUND_WARNING, "other"] });
    expect(evaluateChecks(more, expected).warnings).toBe(false);
  });

  test("fails save without the hint", () => {
    expect(evaluateChecks(facts(RECEIPTS), expected).save).toBe(false);
  });
});

describe("taskTriggerProblems", () => {
  const notify = (type: string, click?: string) => ({
    trigger: { type },
    steps: { notify: { type: "notify-ntfy", message: "Task", ...(click ? { click } : {}) } },
    edges: [],
  });

  test("needs the expected trigger and the link to the task", () => {
    expect(taskTriggerProblems(notify("human-task", "{{trigger.payload.url}}"), "human-task")).toEqual([]);
    expect(taskTriggerProblems(notify("schedule"), "human-task-due")).toEqual([
      'the trigger is "schedule", expected "human-task-due"',
      "no step uses the link to the task",
    ]);
  });
});

describe("extendsExisting", () => {
  const before = { steps: { a: { type: "emit", event: "a" } }, edges: [] };
  const extended = { steps: { ...before.steps, b: { type: "emit", event: "b" } }, edges: [] };

  test("needs the old steps unchanged, a new one, and no second workflow", () => {
    expect(extendsExisting(extended, { definition: before, files: 1 })).toBe(true);
    expect(extendsExisting(extended, { definition: before, files: 2 })).toBe(false);
    expect(extendsExisting(before, { definition: before, files: 1 })).toBe(false);
    const changed = { ...extended, steps: { ...extended.steps, a: { type: "emit", event: "x" } } };
    expect(extendsExisting(changed, { definition: before, files: 1 })).toBe(false);
  });
});

describe("leavesNotifyingToTask", () => {
  const task = (notify: Record<string, unknown>, more = {}) => ({
    steps: { review: { type: "humanTask", title: "Review", ...notify }, ...more },
  });

  test("accepts a task that notifies, also when it was turned on", () => {
    expect(leavesNotifyingToTask(task({}), { definition: task({}), files: 1 })).toBe(true);
    expect(leavesNotifyingToTask(task({ notify: true }), { definition: task({ notify: false }), files: 1 })).toBe(true);
  });

  test("refuses a task that stays silent, an added step, and a second workflow", () => {
    const off = task({ notify: false });
    expect(leavesNotifyingToTask(off, { definition: off, files: 1 })).toBe(false);
    const extra = task({}, { push: { type: "notify-ntfy" } });
    expect(leavesNotifyingToTask(extra, { definition: task({}), files: 1 })).toBe(false);
    expect(leavesNotifyingToTask(task({}), { definition: task({}), files: 2 })).toBe(false);
  });
});

describe("misroutedTasks", () => {
  const routes = [
    { priority: "normal" as const, roles: ["accounting", "hr"], topics: ["accounting"] },
    { priority: "normal" as const, roles: ["accounting-external"], topics: [] },
  ];
  const workflow = (condition: Record<string, unknown>) => ({
    trigger: { type: "human-task" },
    steps: {
      gate: { type: "if", condition: { ref: "{{trigger.payload.assignees.roles}}", ...condition } },
      notify: { type: "notify-ntfy", topic: "accounting", message: "Task" },
    },
    edges: [{ from: "gate", to: "notify", branch: "then" }],
  });

  test("passes when each task reaches its topics", async () => {
    expect(await misroutedTasks(workflow({ contains: "accounting" }), routes)).toEqual([]);
  });

  test("finds a condition that never matches", async () => {
    expect(await misroutedTasks(workflow({ matches: "(^|,)accounting(,|$)" }), routes)).toEqual([
      "a normal task for accounting, hr reaches [], expected [accounting]",
    ]);
  });
});
