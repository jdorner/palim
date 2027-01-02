/**
 * Property tests for the run kernel: random valid workflows are played in
 * random event order, without I/O. `runKernel.test.ts` checks single examples.
 *
 * A known defect is kept as a `test.failing` example at the end. The random
 * workflows leave its graph shapes out (see `hasKnownDefect`).
 */

import { describe, expect, test } from "bun:test";
import { edgeId, type TopologyEdge } from "@shared/workflowTopology";
import * as fc from "fast-check";
import { validateCfEdges, validateDag, validateIteratorPairing } from "./dagValidation";
import { definitionTopology } from "./definitionTopology";
import {
  advance,
  classifyIncomingEdges,
  type IterationState,
  isActiveRunStatus,
  type RunEvent,
  type RunState,
} from "./runKernel";
import type { DagWorkflowDefinition, Edge } from "./schemas";

type Steps = DagWorkflowDefinition["steps"];

// --- Random workflows --------------------------------------------------------

const STEP_KINDS = ["agent", "waitFor", "if", "case"] as const;

/** One step of a random graph: its type and where its incoming edges come from. */
interface NodePlan {
  kind: (typeof STEP_KINDS)[number];
  /** Picks earlier nodes (and the branch to leave them on); none makes the node a root. */
  sources: { node: number; branch: number }[];
}

/** One top-level node: a step, or a whole loop with its own body. */
interface BlockPlan extends NodePlan {
  body: NodePlan[] | null;
}

const sources = fc.array(fc.record({ node: fc.nat(20), branch: fc.nat(3) }), { maxLength: 3 });
const nodePlan: fc.Arbitrary<NodePlan> = fc.record({ kind: fc.constantFrom(...STEP_KINDS), sources });
const blockPlan: fc.Arbitrary<BlockPlan> = fc.record({
  kind: fc.constantFrom(...STEP_KINDS),
  sources,
  body: fc.option(fc.array(nodePlan, { minLength: 1, maxLength: 5 }), { freq: 2 }),
});

/** Labels an `if`/`case` node can be left on. `case` also falls back to `c`. */
const BRANCHES: Record<string, string[]> = { if: ["then", "else"], case: ["a", "b", "c"] };

/**
 * Builds a workflow from a plan. Every loop body leads to its aggregator.
 *
 * @param blocks - The top-level nodes in execution order
 * @param extra - Further forward edges between any two steps, also across loop borders
 */
function buildWorkflow(
  blocks: BlockPlan[],
  extra: { from: number; to: number; branch: number }[],
): DagWorkflowDefinition {
  const steps: Steps = {};
  const edges = new Map<string, Edge>();
  const connect = (from: string, to: string, pick: number) => {
    const type = steps[from]!.type;
    const labels = type === "iterator" ? ["each"] : BRANCHES[type];
    const branch = labels?.[pick % labels.length];
    edges.set(edgeId(from, to, branch), branch ? { from, to, branch } : { from, to });
  };
  const add = (slug: string, kind: NodePlan["kind"]) => {
    steps[slug] = {
      agent: { type: "agent", prompt: "x" },
      waitFor: { type: "waitFor", event: "e" },
      if: { type: "if", condition: { ref: "x", equals: "y" } },
      case: { type: "case", match: "x", paths: ["a", "b"], default: "c" },
    }[kind] as Steps[string];
  };
  const exits: string[] = [];
  for (const [i, block] of blocks.entries()) {
    const entry = `n${i}`;
    const from = exits.length === 0 ? [] : block.sources.map((s) => [exits[s.node % exits.length]!, s.branch] as const);
    if (!block.body) add(entry, block.kind);
    else steps[entry] = { type: "iterator", items: "x" } as Steps[string];
    for (const [source, branch] of from) connect(source, entry, branch);
    if (!block.body) {
      exits.push(entry);
      continue;
    }
    const inner: string[] = [];
    for (const [j, node] of block.body.entries()) {
      const slug = `${entry}_${j}`;
      add(slug, node.kind);
      if (inner.length === 0 || node.sources.length === 0) connect(entry, slug, 0);
      else for (const s of node.sources) connect(inner[s.node % inner.length]!, slug, s.branch);
      inner.push(slug);
    }
    const collect = `${entry}_collect`;
    steps[collect] = { type: "aggregator", iterator: entry } as Steps[string];
    for (const slug of inner) {
      const out = [...edges.values()].filter((e) => e.from === slug);
      if (out.length === 0)
        for (const [k] of (BRANCHES[steps[slug]!.type] ?? [""]).entries()) connect(slug, collect, k);
    }
    exits.push(collect);
  }
  const slugs = Object.keys(steps);
  for (const e of extra) {
    const [a, b] = [e.from % slugs.length, e.to % slugs.length].sort((x, y) => x - y) as [number, number];
    if (a !== b) connect(slugs[a]!, slugs[b]!, e.branch);
  }
  return { name: "wf", trigger: { type: "manual" }, steps, edges: [...edges.values()] };
}

const isValid = (def: DagWorkflowDefinition) =>
  [validateDag, validateCfEdges, validateIteratorPairing].every((validate) => validate(def).length === 0);

/**
 * Whether a graph has an edge across a loop border that the kernel is known to
 * handle wrongly (the `test.failing` example below). Delete it with the defect.
 */
function hasKnownDefect(def: DagWorkflowDefinition): boolean {
  const topology = definitionTopology(def);
  return topology.slugs.some((iterator) => {
    const body = topology.iteratorBody(iterator);
    if (!body) return false;
    const inside = (slug: string) => body.steps.has(slug);
    const mayBeSkipped = [...topology.ancestors(iterator)].some(
      (s) => BRANCHES[topology.typeOf(s)!] || topology.typeOf(s) === "iterator",
    );
    const entersLoop = (e: TopologyEdge) =>
      (inside(e.to) || e.to === body.aggregator) && !inside(e.from) && e.from !== iterator;
    return mayBeSkipped && topology.edges.some(entersLoop);
  });
}

const workflow = fc
  .tuple(
    fc.array(blockPlan, { minLength: 1, maxLength: 5 }),
    fc.array(fc.record({ from: fc.nat(40), to: fc.nat(40), branch: fc.nat(3) }), { maxLength: 3 }),
  )
  .map(([blocks, extra]) => buildWorkflow(blocks, extra))
  .filter((def) => isValid(def) && !hasKnownDefect(def));

// --- Playing a run -----------------------------------------------------------

/** Work the kernel asked for and the outside world has not answered yet. */
interface OpenWork {
  slug: string;
  kind: "dispatch" | "evaluate" | "register" | "signal";
  /** How often the step had started before. */
  pass: number;
}

interface PlayOptions {
  /** Answers of if/case/iterator nodes, picked by step and pass, so they do not depend on the order. */
  choices: number[];
  /** Picks the open work that is answered next, turn by turn. */
  order: number[];
  /** The turn in which the answered step fails or the run is cancelled. */
  stop?: { turn: number; cancel: boolean };
}

/** Plays a run to its end and checks the start rules on the way. */
function play(def: DagWorkflowDefinition, { choices, order, stop }: PlayOptions): RunState {
  const topology = definitionTopology(def);
  const { slugs } = topology;
  const starts: Record<string, number> = {};
  const open: OpenWork[] = [];
  let state: RunState = {
    id: "run",
    workflowName: def.name,
    status: "running",
    stepStatuses: Object.fromEntries(slugs.map((s) => [s, "pending"])),
    edgeStates: Object.fromEntries(def.edges.map((e) => [edgeId(e.from, e.to, e.branch), "pending"])),
    stepResults: {},
  };

  const send = (event: RunEvent) => {
    const wasActive = isActiveRunStatus(state.status);
    const { patch, effects } = advance(state, def, event);
    state = {
      ...state,
      status: patch.status ?? state.status,
      stepStatuses: { ...state.stepStatuses, ...patch.stepStatuses },
      edgeStates: { ...state.edgeStates, ...patch.edgeStates },
      stepResults: { ...state.stepResults, ...patch.stepResults },
    };
    for (const effect of effects) {
      if (effect.type !== "dispatch" && effect.type !== "evaluate" && effect.type !== "register") continue;
      const { slug, type: kind } = effect;
      if (!wasActive || !isActiveRunStatus(state.status)) throw new Error(`"${slug}" started after the run ended`);
      const incoming = topology.incoming(slug).map((e) => edgeId(e.from, e.to, e.branch));
      if (incoming.length > 0 && classifyIncomingEdges(state.edgeStates, incoming) !== "ready") {
        throw new Error(`"${slug}" started before its join was ready`);
      }
      const pass = starts[slug] ?? 0;
      const loop = topology.enclosingIterator(slug);
      const currentPass = loop ? (state.stepResults[loop] as IterationState).cursor : 0;
      if (pass > currentPass) throw new Error(`"${slug}" started twice in pass ${currentPass}`);
      starts[slug] = pass + 1;
      open.push({ slug, kind, pass });
    }
  };

  const answer = ({ slug, kind, pass }: OpenWork) => {
    const choice = choices[(slugs.indexOf(slug) * 7 + pass) % choices.length]!;
    const result = `${slug}#${pass}`;
    if (kind === "dispatch") send({ type: "stepCompleted", slug, result });
    else if (kind === "register") {
      send({ type: "waitRegistered", slug, event: "e", inputSchema: null });
      if (state.stepStatuses[slug] === "waiting-signal") open.push({ slug, kind: "signal", pass });
    } else if (kind === "signal") {
      const otherSignalsPending = slugs.some((s) => s !== slug && state.stepStatuses[s] === "waiting-signal");
      send({ type: "signalReceived", slug, payload: result, otherSignalsPending });
    } else if (topology.typeOf(slug) === "if") {
      send({ type: "ifEvaluated", slug, condition: choice % 2 === 0, value: null });
    } else if (topology.typeOf(slug) === "case") {
      send({ type: "caseEvaluated", slug, value: ["a", "b", "other"][choice % 3]! });
    } else {
      send({ type: "iteratorEvaluated", slug, items: Array.from({ length: choice % 4 }, (_, i) => i) });
    }
  };

  send({ type: "runStarted" });
  for (let turn = 0; open.length > 0; turn++) {
    if (turn > 1000) throw new Error("the run does not come to an end");
    const [next] = open.splice(order[turn % order.length]! % open.length, 1) as [OpenWork];
    if (turn !== stop?.turn) answer(next);
    else if (stop.cancel) send({ type: "runCancelled", reason: "cancelled" });
    else send({ type: "stepFailed", slug: next.slug, reason: "boom" });
  }
  return state;
}

const choices = fc.array(fc.nat(11), { minLength: 1, maxLength: 20 });
const order = fc.array(fc.nat(30), { minLength: 1, maxLength: 30 });
const RUNS = { numRuns: 1500 };

describe("random workflows in random event order", () => {
  test("a run without errors completes, loops over every item, and ends in the same state in any order", () => {
    fc.assert(
      fc.property(workflow, choices, order, order, (def, choices, order, otherOrder) => {
        const state = play(def, { choices, order });
        expect(state.status).toBe("completed");
        for (const [slug, step] of Object.entries(def.steps)) {
          if (step.type !== "iterator" || state.stepStatuses[slug] !== "completed") continue;
          const { cursor, items } = state.stepResults[slug] as IterationState;
          expect(cursor).toBe(items.length);
        }
        expect(play(def, { choices, order: otherOrder })).toEqual(state);
      }),
      RUNS,
    );
  });

  test("a failed step or a cancellation ends the run, and late answers start nothing", () => {
    const stop = fc.record({ turn: fc.nat(12), cancel: fc.boolean() });
    fc.assert(
      fc.property(workflow, choices, order, stop, (def, choices, order, stop) => {
        const state = play(def, { choices, order, stop });
        // A short run may be over before the turn comes.
        expect(["completed", "failed"]).toContain(state.status);
        if (state.status !== "failed") return;
        for (const status of Object.values(state.stepStatuses))
          expect(["completed", "failed", "dead"]).toContain(status);
      }),
      RUNS,
    );
  });
});

describe("edges across a loop border", () => {
  const agent = { type: "agent", prompt: "x" } as Steps[string];
  const check = { type: "if", condition: { ref: "x", equals: "y" } } as Steps[string];
  const loop = { type: "iterator", items: "x" } as Steps[string];
  const collect = { type: "aggregator", iterator: "loop" } as Steps[string];

  /** Plays a valid workflow in order; `choices` are picked as in `play`. */
  const run = (steps: Steps, edges: Edge[], choice: (slug: string, pass: number) => number) => {
    const def: DagWorkflowDefinition = { name: "wf", trigger: { type: "manual" }, steps, edges };
    if (!isValid(def)) throw new Error("invalid example");
    const slugs = Object.keys(steps);
    const choices = Array.from({ length: slugs.length * 7 }, (_, i) => choice(slugs[Math.floor(i / 7)]!, i % 7));
    return play(def, { choices, order: [0] });
  };

  test("an empty loop with a step beside it still ends the run", () => {
    const state = run(
      { loop, body: agent, beside: agent, collect },
      [
        { from: "loop", to: "body", branch: "each" },
        { from: "body", to: "beside" },
        { from: "body", to: "collect" },
      ],
      () => 0,
    );
    expect(state.status).toBe("completed");
  });

  test("an empty loop waits for the aggregator's other predecessors", () => {
    const state = run(
      { loop, body: agent, other: agent, collect },
      [
        { from: "loop", to: "body", branch: "each" },
        { from: "body", to: "collect" },
        { from: "other", to: "collect" },
      ],
      () => 0,
    );
    expect(state.stepStatuses.other).toBe("completed");
  });

  test("an empty loop waits for a step that leads into its body", () => {
    const state = run(
      { loop, other: agent, body: agent, collect },
      [
        { from: "loop", to: "body", branch: "each" },
        { from: "other", to: "body" },
        { from: "body", to: "collect" },
      ],
      () => 0,
    );
    expect(state.stepStatuses.other).toBe("completed");
  });

  test("a branch that leaves the loop keeps the outcome of the first pass", () => {
    // check -then-> beside is taken in the second pass only.
    const state = run(
      { loop, check, beside: agent, collect, other: agent },
      [
        { from: "loop", to: "check", branch: "each" },
        { from: "check", to: "beside", branch: "then" },
        { from: "check", to: "collect", branch: "else" },
        { from: "other", to: "beside" },
      ],
      (slug, pass) => (slug === "loop" ? 2 : pass === 0 ? 1 : 0),
    );
    expect(state.edgeStates["check:beside:then"]).toBe("dead");
    expect(state.status).toBe("completed");
  });

  // Known defect. `hasKnownDefect` keeps its graph shapes out of the random workflows.
  test.failing("a skipped loop does not fail the run when its aggregator has another predecessor", () => {
    const state = run(
      { check, loop, body: agent, collect },
      [
        { from: "check", to: "loop", branch: "else" },
        { from: "check", to: "collect", branch: "then" },
        { from: "loop", to: "body", branch: "each" },
        { from: "body", to: "collect" },
      ],
      () => 0,
    );
    expect(state.status).toBe("completed");
  });
});
