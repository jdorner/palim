/**
 * Checks of the workflow design eval: pure functions from a written workflow
 * definition (plus what the eval server said about it) to pass/fail per check.
 *
 * Graph questions ("is this step inside an iterator body") are answered by
 * `analyzeWorkflowGraph`, the single source of the graph rules.
 *
 * @module
 */

import { analyzeWorkflowGraph, type TopologyEdge } from "@shared/workflowTopology";
import { type Condition, evaluateCondition } from "@src/extensions/core/workflows/condition";
import { resolveConditionValue } from "@src/extensions/core/workflows/conditionValue";
import { findUndeclaredConfigKeys } from "@src/extensions/core/workflows/configKeys";
import { findFreeTextReadAsData } from "@src/extensions/core/workflows/designWarnings";
import type { DagStepDef } from "@src/extensions/core/workflows/schemas";
import { setupCardFor } from "@src/extensions/core/workflows/setupCards";
import { resolveTemplates, type TemplateContext } from "@src/extensions/core/workflows/template";
import { PORTAL_UNBOUND_WARNING } from "@src/extensions/core/workflows/triggerRefs";
import type { PortalExpectations, ScenarioExpectations, TaskRoute } from "./scenarios";

/** The checks, in report order, with the column header and what a pass means. */
export const CHECKS = [
  { id: "file", label: "file", description: "a workflow file was written and parses" },
  { id: "valid", label: "valid", description: "the definition has no validation errors" },
  { id: "draft", label: "draft", description: "the workflow is a draft, as every prompt asks" },
  { id: "loop", label: "loop", description: "loop as expected (iterator with an agent step inside, or no iterator)" },
  { id: "steps", label: "steps", description: "every step type the scenario asks for is used" },
  {
    id: "schema",
    label: "schema",
    description:
      "every agent step whose result fields are read (directly or through an aggregator) has an outputSchema",
  },
  {
    id: "config",
    label: "config",
    description: "no step sets a config field its step type does not declare",
  },
  {
    id: "prompt",
    label: "prompt",
    description:
      "no agent step with an outputSchema describes the answer shape in its prompt (the engine adds it from the schema)",
  },
  {
    id: "nullable",
    label: "nullable",
    description: 'every result field the scenario says may be empty has the hint "any" in an agent outputSchema',
  },
  {
    id: "count",
    label: "count",
    description: "no agent step reads a loop's aggregated results (counts and totals use template functions)",
  },
  {
    id: "portal",
    label: "portal",
    description: "a portal scenario has a portal trigger with a form (and a file field where it asks for files)",
  },
  {
    id: "task",
    label: "task",
    description:
      "a portal scenario has exactly one humanTask outside any loop (for checking entries: a table prefilled by initial and a files block)",
  },
  {
    id: "save",
    label: "save",
    description: "a portal scenario's reply tells the user to save the workflow once in the editor",
  },
  {
    id: "taskTrigger",
    label: "trigger",
    description:
      "a workflow that notifies about portal tasks starts on the expected task trigger and uses the task's link",
  },
  {
    id: "routing",
    label: "routing",
    description: "a workflow that notifies about portal tasks sends to the right topics for each example task",
  },
  {
    id: "extend",
    label: "extend",
    description:
      "a scenario with an existing workflow extends that one: no second workflow, its steps unchanged, new ones added",
  },
  {
    id: "notify",
    label: "notify",
    description:
      "a request to notify the assignees of a task is left to its humanTask step: notify is on, no step or workflow added",
  },
  {
    id: "warnings",
    label: "no-warn",
    description:
      "the analyzer reports zero warnings (apart from the unbound portal trigger: only saving in the editor fixes it, see save)",
  },
  {
    id: "cards",
    label: "cards",
    description:
      "every warning about a missing connection, secret, variable, schedule or webhook has a setup card in the chat",
  },
  { id: "types", label: "types", description: "every step type used is registered" },
] as const;

/** Id of one check. */
export type CheckId = (typeof CHECKS)[number]["id"];

/** Result per check: passed, failed, or `null` when the check does not apply to the scenario. */
export type CheckResults = Record<CheckId, boolean | null>;

/** What is known about one run's written workflow. */
export interface RunFacts {
  /** The parsed workflow file, or `null` when no file was written or it does not parse. */
  definition: unknown;
  /** Errors of the server's validation; `null` when it was not asked (no definition). */
  validationErrors: readonly string[] | null;
  /** Messages of the analyzer warnings; `null` when the analyzer was not asked or the definition is invalid. */
  warnings: readonly string[] | null;
  /** The chat cards the agent showed (`present`), in order. */
  presented: readonly PresentedCard[];
  /**
   * Step types the eval deployment offers (engine and extension-registered),
   * each with its config JSON Schema when it declares one.
   */
  stepTypes: ReadonlyMap<string, unknown>;
  /** For a scenario with an existing workflow: that workflow, and how many workflow files there are now. */
  existing?: { definition: unknown; files: number };
  /** For a scenario with `routes`: what {@link misroutedTasks} found. */
  misrouted?: readonly string[];
  /** The agent's last chat reply ("" when there is none). */
  finalText?: string;
}

/** A chat card as far as the checks read it. */
export interface PresentedCard {
  type: string;
  ref: string;
}

/**
 * Lists the warnings about a missing prerequisite that the agent showed no
 * setup card for.
 *
 * @param warnings - The analyzer warnings
 * @param presented - The cards the agent showed
 * @returns The setup cards that are missing (empty when every one was shown)
 */
export function missingSetupCards(warnings: readonly string[], presented: readonly PresentedCard[]): PresentedCard[] {
  const needed = warnings.flatMap((warning) => {
    const card = setupCardFor(warning);
    return card ? [{ type: card.type, ref: card.ref }] : [];
  });
  return needed.filter((card) => !presented.some((p) => p.type === card.type && p.ref === card.ref));
}

/** A step as far as the checks read it. */
type LooseStep = Record<string, unknown>;

/**
 * Reads the steps of a possibly invalid definition.
 *
 * @param definition - The parsed workflow file
 * @returns The step records keyed by slug (empty when there are none)
 */
function stepsOf(definition: unknown): Record<string, LooseStep> {
  const steps = (definition as { steps?: unknown } | null)?.steps;
  if (steps === null || typeof steps !== "object" || Array.isArray(steps)) return {};
  const out: Record<string, LooseStep> = {};
  for (const [slug, step] of Object.entries(steps)) {
    if (step !== null && typeof step === "object" && !Array.isArray(step)) out[slug] = step as LooseStep;
  }
  return out;
}

/**
 * Reads the edges of a possibly invalid definition.
 *
 * @param definition - The parsed workflow file
 * @returns The well-formed edges (empty when there are none)
 */
function edgesOf(definition: unknown): TopologyEdge[] {
  const edges = (definition as { edges?: unknown } | null)?.edges;
  if (!Array.isArray(edges)) return [];
  return edges.filter(
    (e): e is TopologyEdge =>
      e !== null && typeof e === "object" && typeof e.from === "string" && typeof e.to === "string",
  );
}

/**
 * Collects every string value inside a JSON-like value.
 *
 * @param value - Any parsed JSON5 value
 * @param into - Receives the strings
 */
function collectStrings(value: unknown, into: string[]): void {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, into);
  else if (value !== null && typeof value === "object") for (const v of Object.values(value)) collectStrings(v, into);
}

/**
 * Tells whether a text references the result of the given step, as
 * `steps.<slug>.result` or `steps["<slug>"].result`.
 *
 * @param text - A template string
 * @param slug - The referenced step
 * @returns True when the text reads that step's result
 */
function referencesResult(text: string, slug: string): boolean {
  return (
    text.includes(`steps.${slug}.result`) ||
    text.includes(`steps["${slug}"].result`) ||
    text.includes(`steps['${slug}'].result`)
  );
}

/**
 * Finds the agent steps that have no `outputSchema` although another step
 * reads a field of their result: directly, or through the aggregator that
 * collects them. A bare `{{steps.<agent>.result}}` (free text handed on) does
 * not count. The rule is the analyzer's own (`findFreeTextReadAsData`, the
 * "free text read as data" warning), so check and warning agree.
 *
 * @param definition - The parsed workflow file
 * @returns The slugs of those agent steps
 */
export function agentStepsMissingSchema(definition: unknown): string[] {
  const steps = stepsOf(definition);
  const topology = analyzeWorkflowGraph(steps, edgesOf(definition));
  return [...findFreeTextReadAsData(steps as Record<string, DagStepDef>, topology).keys()];
}

/**
 * Finds the agent steps that read an aggregator's result, i.e. that are handed
 * all items of a loop at once. For a report of counts or totals that is the
 * LLM doing arithmetic; template functions (`count`, `sum`, `where`) do it
 * exactly.
 *
 * @param definition - The parsed workflow file
 * @returns The slugs of those agent steps
 */
export function agentStepsReadingAggregates(definition: unknown): string[] {
  const steps = stepsOf(definition);
  const aggregators = Object.keys(steps).filter((slug) => steps[slug]!.type === "aggregator");
  const found: string[] = [];
  for (const [slug, step] of Object.entries(steps)) {
    if (step.type !== "agent") continue;
    const strings: string[] = [];
    collectStrings(step, strings);
    if (aggregators.some((agg) => strings.some((s) => referencesResult(s, agg)))) found.push(slug);
  }
  return found;
}

/**
 * Finds config fields that a step sets although its step type's config schema
 * does not declare them (for example `search.unseen` on `imap-fetch`, whose
 * field is `seen`). Step types without a config schema are skipped. The rule
 * is the server's own (`findUndeclaredConfigKeys`); this check also counts
 * the keys a closed schema rejects.
 *
 * @param definition - The parsed workflow file
 * @param stepTypes - Config JSON Schema per step type
 * @returns `<slug>.<path>` of every undeclared field
 */
export function undeclaredConfigFields(definition: unknown, stepTypes: ReadonlyMap<string, unknown>): string[] {
  const found: string[] = [];
  for (const [slug, step] of Object.entries(stepsOf(definition))) {
    const schema = typeof step.type === "string" ? stepTypes.get(step.type) : undefined;
    if (!schema) continue;
    for (const key of findUndeclaredConfigKeys(step, schema)) found.push(`${slug}.${key.path}`);
  }
  return found;
}

/** Phrases that ask for an answer format, which the engine already adds from `outputSchema`. */
const FORMAT_INSTRUCTION =
  /\bjson\b|\b(respond|reply|answer)\s+(only\s+)?with\b|\b(in|use)\s+(this|the following)\s+(format|structure)\b/i;

/**
 * Reads a step's prompt.
 *
 * @param step - The step
 * @returns The prompt text, or "" when there is none
 */
function promptText(step: LooseStep): string {
  return typeof step.prompt === "string" ? step.prompt : "";
}

/**
 * Finds the agent steps with an `outputSchema` whose prompt still describes
 * the answer shape: asks for JSON, says "respond with" or "in this format",
 * or spells out a schema field as a JSON key (`"label":`). The engine adds the
 * shape from the schema, and a second description in the prompt can
 * contradict it (e.g. allow `null` where the schema says `"string"`).
 *
 * @param definition - The parsed workflow file
 * @returns The slugs of those agent steps
 */
export function agentPromptsWithFormat(definition: unknown): string[] {
  const found: string[] = [];
  for (const [slug, step] of Object.entries(stepsOf(definition))) {
    const schema = step.outputSchema;
    if (step.type !== "agent" || schema === null || typeof schema !== "object") continue;
    const prompt = promptText(step);
    const spellsOutField = Object.keys(schema).some(
      (key) => prompt.includes(`"${key}":`) || prompt.includes(`'${key}':`),
    );
    if (FORMAT_INSTRUCTION.test(prompt) || spellsOutField) found.push(slug);
  }
  return found;
}

/**
 * Tells whether any agent step has an `outputSchema` object.
 *
 * @param definition - The parsed workflow file
 * @returns True when at least one agent step declares a result shape
 */
function hasAgentSchema(definition: unknown): boolean {
  return Object.values(stepsOf(definition)).some(
    (step) => step.type === "agent" && step.outputSchema !== null && typeof step.outputSchema === "object",
  );
}

/**
 * Finds the result fields that may be empty but are not declared with the
 * hint `"any"` (the only hint that accepts `null`). A field counts as declared
 * when a top-level key of some agent step's `outputSchema` has its name.
 *
 * @param definition - The parsed workflow file
 * @param fields - Field names the scenario says may be empty
 * @returns The fields that are missing or have another hint
 */
export function nullableFieldsNotAny(definition: unknown, fields: readonly string[]): string[] {
  const hints = new Map<string, unknown>();
  for (const step of Object.values(stepsOf(definition))) {
    const schema = step.outputSchema;
    if (step.type !== "agent" || schema === null || typeof schema !== "object") continue;
    for (const [key, hint] of Object.entries(schema)) if (!hints.has(key) || hint === "any") hints.set(key, hint);
  }
  return fields.filter((field) => hints.get(field) !== "any");
}

/**
 * Tells whether at least one `agent` step lies inside an iterator body.
 *
 * @param definition - The parsed workflow file
 * @returns True when an iterator exists and an agent step is in its body
 */
export function hasAgentInLoop(definition: unknown): boolean {
  const steps = stepsOf(definition);
  const topology = analyzeWorkflowGraph(steps, edgesOf(definition));
  return Object.entries(steps).some(
    ([slug, step]) => step.type === "agent" && topology.enclosingIterator(slug) !== undefined,
  );
}

/**
 * Reads a plain object, or `undefined` for anything else.
 *
 * @param value - Any parsed JSON5 value
 * @returns The object, or `undefined`
 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Reads the field schemas of a form (`form.schema.properties`).
 *
 * @param form - A form of a portal trigger or a humanTask
 * @returns The field schemas by key (empty when there are none)
 */
function formFields(form: unknown): Record<string, Record<string, unknown>> {
  const properties = asRecord(asRecord(asRecord(form)?.schema)?.properties) ?? {};
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, field] of Object.entries(properties)) {
    const record = asRecord(field);
    if (record) out[key] = record;
  }
  return out;
}

/**
 * Tells whether a field takes a file or a list of files.
 *
 * @param field - A field schema
 * @returns True for a file field
 */
function isFileField(field: Record<string, unknown>): boolean {
  return field.format === "file" || (field.type === "array" && asRecord(field.items)?.format === "file");
}

/**
 * Tells whether a field is a table (a list of rows with columns).
 *
 * @param field - A field schema
 * @returns True for a table field
 */
function isTableField(field: Record<string, unknown>): boolean {
  const items = asRecord(field.items);
  return field.type === "array" && items?.type === "object" && items.format !== "file";
}

/**
 * Tells whether a layout contains a `files` block, at any depth.
 *
 * @param value - A layout or a part of it
 * @returns True when a `{ type: "files" }` block is found
 */
function hasFilesBlock(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasFilesBlock);
  const record = asRecord(value);
  if (!record) return false;
  return record.type === "files" || hasFilesBlock(record.items);
}

/**
 * Lists what is wrong with a portal trigger: not a portal trigger, no form
 * fields, or no file field where the scenario asks for files.
 *
 * @param definition - The parsed workflow file
 * @param expected - The portal expectations
 * @returns The problems (empty when the trigger fits)
 */
export function portalTriggerProblems(definition: unknown, expected: PortalExpectations): string[] {
  const trigger = asRecord(asRecord(definition)?.trigger);
  if (trigger?.type !== "portal") return ["the trigger is not a portal trigger"];
  const fields = Object.values(formFields(asRecord(trigger.portal)?.form));
  if (fields.length === 0) return ["the portal trigger has no form fields"];
  if (expected.files && !fields.some(isFileField)) return ["the portal form has no file field"];
  return [];
}

/**
 * Lists what is wrong with the human task of a portal workflow: not exactly
 * one `humanTask`, one inside a loop, or (for checking extracted entries) no
 * table field prefilled through `initial` or no `files` block in the layout.
 *
 * @param definition - The parsed workflow file
 * @param expected - The portal expectations
 * @returns The problems (empty when the task fits)
 */
export function reviewTaskProblems(definition: unknown, expected: PortalExpectations): string[] {
  const steps = stepsOf(definition);
  const tasks = Object.entries(steps).filter(([, step]) => step.type === "humanTask");
  if (tasks.length !== 1) return [`expected exactly one humanTask, found ${tasks.length}`];
  const [slug, task] = tasks[0]!;
  const problems: string[] = [];
  const topology = analyzeWorkflowGraph(steps, edgesOf(definition));
  if (topology.enclosingIterator(slug) !== undefined) problems.push(`humanTask "${slug}" is inside a loop`);
  if (expected.reviewTable) {
    const form = asRecord(task.form);
    const initial = asRecord(form?.initial) ?? {};
    const tables = Object.entries(formFields(form)).filter(([, field]) => isTableField(field));
    if (!tables.some(([key]) => typeof initial[key] === "string" && initial[key] !== "")) {
      problems.push(`humanTask "${slug}" has no table field prefilled through initial`);
    }
    if (!hasFilesBlock(form?.layout)) problems.push(`humanTask "${slug}" shows no files block in its layout`);
  }
  return problems;
}

/**
 * Tells whether an existing workflow was extended: it is still the only
 * workflow, has all its steps unchanged, and got at least one more.
 *
 * @param definition - The workflow after the turn
 * @param existing - The workflow before the turn, and the number of workflow files after it
 * @returns True when it was extended
 */
export function extendsExisting(definition: unknown, existing: NonNullable<RunFacts["existing"]>): boolean {
  const before = stepsOf(existing.definition);
  const after = stepsOf(definition);
  return (
    existing.files === 1 &&
    Object.keys(after).length > Object.keys(before).length &&
    Object.entries(before).every(([slug, step]) => Bun.deepEquals(after[slug], step))
  );
}

/**
 * Tells whether an existing workflow leaves notifying the assignees to its
 * `humanTask` steps: `notify` is not off, and nothing else was added or changed.
 *
 * @param definition - The workflow after the turn (the existing one when nothing was written)
 * @param existing - The workflow before the turn, and the number of workflow files after it
 * @returns True when the tasks notify by themselves and the rest is unchanged
 */
export function leavesNotifyingToTask(definition: unknown, existing: NonNullable<RunFacts["existing"]>): boolean {
  const withoutNotify = (steps: ReturnType<typeof stepsOf>) =>
    Object.fromEntries(Object.entries(steps).map(([slug, { notify: _notify, ...step }]) => [slug, step]));
  const after = stepsOf(definition);
  return (
    existing.files === 1 &&
    Object.values(after).every((step) => step.notify !== false) &&
    Bun.deepEquals(withoutNotify(after), withoutNotify(stepsOf(existing.definition)))
  );
}

/**
 * Lists what is wrong with a workflow that notifies about portal tasks:
 * another trigger type, or no step that uses the link to the task.
 *
 * @param definition - The parsed workflow file
 * @param expected - The trigger type it must start on
 * @returns The problems (empty when it fits)
 */
export function taskTriggerProblems(definition: unknown, expected: string): string[] {
  const problems: string[] = [];
  const type = asRecord(asRecord(definition)?.trigger)?.type;
  if (type !== expected) problems.push(`the trigger is "${String(type)}", expected "${expected}"`);
  const strings: string[] = [];
  collectStrings(stepsOf(definition), strings);
  if (!strings.some((text) => text.includes("trigger.payload.url"))) problems.push("no step uses the link to the task");
  return problems;
}

/**
 * Follows a workflow from its start for each example task, evaluating the `if`
 * steps like the engine does, and compares the `notify-ntfy` topics it reaches
 * with the expected ones. Steps of other types are passed without running.
 *
 * @param definition - The workflow definition
 * @param routes - The example tasks with the topics expected for each
 * @returns One message per task that reaches other topics (empty when all are right)
 */
export async function misroutedTasks(definition: unknown, routes: readonly TaskRoute[]): Promise<string[]> {
  const steps = stepsOf(definition);
  const edges = edgesOf(definition);
  const roots = Object.keys(steps).filter((slug) => !edges.some((edge) => edge.to === slug));
  const problems: string[] = [];
  for (const { priority, roles, topics } of routes) {
    const ctx: TemplateContext = {
      stepResults: {},
      triggerPayload: {
        taskId: "task-1",
        title: "Example",
        priority,
        createdAt: "2026-01-01T00:00:00.000Z",
        dueAt: null,
        assignees: { users: [], roles },
        workflow: null,
        url: "https://example.com/portal/#/tasks/task-1",
      },
    };
    const reached = new Set<string>();
    const queue = [...roots];
    const seen = new Set<string>();
    for (let slug = queue.shift(); slug !== undefined; slug = queue.shift()) {
      const step = steps[slug];
      if (!step || seen.has(slug)) continue;
      seen.add(slug);
      let branch: string | undefined;
      if (step.type === "if") {
        const condition = step.condition as Condition;
        const { tested } = await resolveConditionValue(condition, ctx);
        branch = evaluateCondition(tested, condition) ? "then" : "else";
      } else if (step.type === "case") {
        const { resolved } = await resolveTemplates(String(step.match), ctx);
        const paths = Array.isArray(step.paths) ? step.paths : [];
        branch = paths.includes(resolved) ? resolved : String(step.default ?? "");
      } else if (step.type === "notify-ntfy") {
        reached.add((await resolveTemplates(String(step.topic ?? ""), ctx)).resolved);
      }
      queue.push(...edges.filter((e) => e.from === slug && e.branch === branch).map((e) => e.to));
    }
    const actual = [...reached].sort();
    if (!Bun.deepEquals(actual, topics)) {
      problems.push(
        `a ${priority} task for ${roles.join(", ")} reaches [${actual.join(", ")}], expected [${topics.join(", ")}]`,
      );
    }
  }
  return problems;
}

/**
 * Tells whether a reply tells the user to save the workflow in the editor
 * (English or German).
 *
 * @param text - The agent's reply
 * @returns True when it mentions the editor and saving
 */
export function mentionsSavingInEditor(text: string): boolean {
  return /editor/i.test(text) && /\bsav(e|ed|ing)\b|speicher/i.test(text);
}

/**
 * Evaluates all checks for one run.
 *
 * Without a definition every check fails: a run that wrote nothing has not
 * met any expectation.
 *
 * @param facts - The written definition and what the eval server said about it
 * @param expected - The scenario's expectations
 * @returns Pass/fail per check, `null` where the check does not apply
 */
export function evaluateChecks(facts: RunFacts, expected: ScenarioExpectations): CheckResults {
  const applies = (applicable: boolean, passed: boolean): boolean | null => (applicable ? passed : null);
  const wantsSteps = (expected.stepTypes?.length ?? 0) > 0;
  const wantsNullable = (expected.nullableFields?.length ?? 0) > 0;
  const wantsCount = expected.countWithFunctions === true;
  const portal = expected.portal;
  const taskTrigger = expected.taskTrigger;

  if (facts.definition === null || facts.definition === undefined) {
    return {
      file: false,
      valid: false,
      draft: false,
      loop: false,
      steps: applies(wantsSteps, false),
      schema: applies(expected.structuredHandoff, false),
      config: false,
      prompt: false,
      nullable: applies(wantsNullable, false),
      count: applies(wantsCount, false),
      portal: applies(portal !== undefined, false),
      task: applies(portal !== undefined, false),
      save: applies(portal !== undefined, false),
      taskTrigger: applies(taskTrigger !== undefined, false),
      routing: applies(expected.routes !== undefined, false),
      extend: applies(facts.existing !== undefined && !expected.notifiesItself, false),
      notify: applies(expected.notifiesItself === true, false),
      warnings: false,
      cards: null,
      types: false,
    };
  }

  const steps = stepsOf(facts.definition);
  const usedTypes = new Set(Object.values(steps).map((s) => (typeof s.type === "string" ? s.type : "")));
  const valid = facts.validationErrors !== null && facts.validationErrors.length === 0;
  const warnings = facts.warnings ?? [];

  return {
    file: true,
    valid,
    // An existing workflow keeps its state: only new ones are asked for as a draft.
    draft: applies(facts.existing === undefined, (facts.definition as { draft?: unknown }).draft === true),
    loop: expected.loop === "required" ? hasAgentInLoop(facts.definition) : !usedTypes.has("iterator"),
    steps: applies(
      wantsSteps,
      (expected.stepTypes ?? []).every((type) => usedTypes.has(type)),
    ),
    schema: applies(expected.structuredHandoff, agentStepsMissingSchema(facts.definition).length === 0),
    config: undeclaredConfigFields(facts.definition, facts.stepTypes).length === 0,
    prompt: applies(hasAgentSchema(facts.definition), agentPromptsWithFormat(facts.definition).length === 0),
    nullable: applies(
      wantsNullable,
      nullableFieldsNotAny(facts.definition, expected.nullableFields ?? []).length === 0,
    ),
    count: applies(wantsCount, agentStepsReadingAggregates(facts.definition).length === 0),
    portal: applies(
      portal !== undefined,
      portal ? portalTriggerProblems(facts.definition, portal).length === 0 : false,
    ),
    task: applies(portal !== undefined, portal ? reviewTaskProblems(facts.definition, portal).length === 0 : false),
    save: applies(portal !== undefined, mentionsSavingInEditor(facts.finalText ?? "")),
    taskTrigger: applies(
      taskTrigger !== undefined,
      taskTrigger !== undefined && taskTriggerProblems(facts.definition, taskTrigger).length === 0,
    ),
    routing: applies(expected.routes !== undefined, facts.misrouted?.length === 0),
    extend: applies(
      facts.existing !== undefined && !expected.notifiesItself,
      facts.existing !== undefined && extendsExisting(facts.definition, facts.existing),
    ),
    notify: applies(
      expected.notifiesItself === true,
      facts.existing !== undefined && leavesNotifyingToTask(facts.definition, facts.existing),
    ),
    warnings: valid && facts.warnings !== null && facts.warnings.every((w) => w === PORTAL_UNBOUND_WARNING),
    cards: applies(
      warnings.some((w) => setupCardFor(w) !== null),
      missingSetupCards(warnings, facts.presented).length === 0,
    ),
    types: usedTypes.size > 0 && [...usedTypes].every((type) => facts.stepTypes.has(type)),
  };
}
