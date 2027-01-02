/**
 * Property tests for the workflow topology: every answer about a random graph
 * is compared with a plain reachability search. `workflowTopology.test.ts`
 * checks single examples.
 */

import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { analyzeWorkflowGraph, type TopologyEdge, type TopologyStep } from "./workflowTopology";

interface Graph {
  steps: TopologyStep[];
  edges: TopologyEdge[];
}

// "constructor" is also an inherited object key, "ghost" never names a step.
const SLUGS = ["a", "b", "c", "d", "e", "f", "g", "constructor"];
const slug = fc.constantFrom(...SLUGS);
const branch = fc.option(fc.constantFrom("then", "else", "each"), { nil: undefined });

const step = fc.record({
  slug,
  type: fc.oneof(
    { weight: 2, arbitrary: fc.constant("agent") },
    { weight: 2, arbitrary: fc.constant("iterator") },
    { weight: 2, arbitrary: fc.constant("aggregator") },
    { weight: 1, arbitrary: fc.constantFrom(undefined, null, 7) },
  ),
  iterator: fc.oneof({ weight: 5, arbitrary: slug }, { weight: 1, arbitrary: fc.constantFrom(undefined, "ghost", 7) }),
});

/** Any graph an editor draft can hold: cycles, duplicate slugs, self-loops, edges to unknown steps. */
const draft: fc.Arbitrary<Graph> = fc.record({
  steps: fc.array(step, { maxLength: 10 }),
  edges: fc.array(
    fc.record({
      from: fc.constantFrom(...SLUGS, "ghost"),
      to: fc.constantFrom(...SLUGS, "ghost"),
      branch,
    }),
    { maxLength: 16 },
  ),
});

/** A draft that always holds the loop a -> b, so that its body is often more than empty. */
const draftWithLoop = draft.map(({ steps, edges }) => ({
  steps: [{ slug: "a", type: "iterator" }, { slug: "b", type: "aggregator", iterator: "a" }, ...steps],
  edges: edges.map((e) => (e.from === "a" ? { ...e, branch: "each" } : e)),
}));

/** A graph without cycles: edges follow a hidden order that differs from the input order. */
const acyclic: fc.Arbitrary<Graph> = fc
  .record({
    steps: fc.uniqueArray(step, { selector: (s) => s.slug, minLength: 1, maxLength: 8 }),
    rank: fc.shuffledSubarray(SLUGS, { minLength: SLUGS.length }),
    edges: fc.array(fc.record({ from: slug, to: slug, branch }), { maxLength: 16 }),
  })
  .map(({ steps, rank, edges }) => ({
    steps,
    edges: edges
      .filter((e) => e.from !== e.to)
      .map((e) => (rank.indexOf(e.from) < rank.indexOf(e.to) ? e : { ...e, from: e.to, to: e.from })),
  }));

/** Steps reachable from `starts` (included), never entering `avoid`. */
function reachable(edges: readonly TopologyEdge[], starts: readonly string[], avoid?: string): Set<string> {
  const found = new Set(starts.filter((s) => s !== avoid));
  for (const from of found) for (const e of edges) if (e.from === from && e.to !== avoid) found.add(e.to);
  return found;
}

const sorted = (slugs: Iterable<string>) => [...slugs].sort();
const check = (graph: fc.Arbitrary<Graph>, holds: (graph: Graph) => void) =>
  fc.assert(fc.property(graph, holds), { numRuns: 2000 });

describe("any draft", () => {
  test("no lookup throws or hangs", () => {
    check(draft, ({ steps, edges }) => {
      const topology = analyzeWorkflowGraph(steps, edges);
      topology.executionOrder();
      topology.deadSteps({ a: "then", ghost: "else" });
      for (const s of [...SLUGS, "ghost"]) {
        topology.typeOf(s);
        topology.incoming(s);
        topology.outgoing(s);
        topology.ancestors(s);
        topology.dominators(s);
        topology.runsBefore("a", s);
        topology.aggregatorOf(s);
        topology.iteratorBody(s);
        topology.enclosingIterator(s);
      }
    });
  });

  test("the execution order holds every step exactly once", () => {
    check(draft, ({ steps, edges }) => {
      const topology = analyzeWorkflowGraph(steps, edges);
      expect(sorted(topology.executionOrder())).toEqual(sorted(new Set(steps.map((s) => s.slug))));
    });
  });

  test("ancestors are the steps that lead to a step", () => {
    check(draft, ({ steps, edges }) => {
      const topology = analyzeWorkflowGraph(steps, edges);
      for (const s of topology.slugs) {
        const leading = topology.slugs.filter((from) =>
          topology.outgoing(from).some((e) => reachable(topology.edges, [e.to]).has(s)),
        );
        expect(sorted(topology.ancestors(s))).toEqual(sorted(leading));
      }
    });
  });

  test("a loop body holds the steps between the iterator and its aggregator, without these two", () => {
    check(draftWithLoop, ({ steps, edges }) => {
      const topology = analyzeWorkflowGraph(steps, edges);
      for (const iterator of topology.slugs) {
        const body = topology.iteratorBody(iterator);
        if (!body) continue;
        const { aggregator } = body;
        const starts = topology.outgoing(iterator).flatMap((e) => (e.branch === "each" ? [e.to] : []));
        const inner = topology.edges.filter((e) => e.from !== aggregator);
        const between = [...reachable(inner, starts)].filter(
          (s) => s !== iterator && s !== aggregator && reachable(topology.edges, [s], iterator).has(aggregator),
        );
        expect(sorted(body.steps)).toEqual(sorted(between));
      }
    });
  });
});

describe("graphs without cycles", () => {
  test("every step comes after its predecessors in the execution order", () => {
    check(acyclic, ({ steps, edges }) => {
      const topology = analyzeWorkflowGraph(steps, edges);
      const order = topology.executionOrder();
      for (const e of topology.edges) expect(order.indexOf(e.from)).toBeLessThan(order.indexOf(e.to));
    });
  });

  test("a dominator is a step without which no root leads to the other one, and runs before it", () => {
    check(acyclic, ({ steps, edges }) => {
      const topology = analyzeWorkflowGraph(steps, edges);
      for (const s of topology.slugs) {
        const needed = topology.slugs.filter((d) => !reachable(topology.edges, topology.roots, d).has(s));
        expect(sorted(topology.dominators(s))).toEqual(sorted(needed));
        for (const d of topology.slugs) expect(topology.runsBefore(d, s)).toBe(d !== s && needed.includes(d));
        for (const d of topology.dominators(s)) if (d !== s) expect(topology.ancestors(s).has(d)).toBe(true);
      }
    });
  });

  test("a step is dead when no root leads to it on the chosen branches, an aggregator only with its loop", () => {
    const choices = fc.dictionary(slug, fc.constantFrom("then", "else", "each"));
    fc.assert(
      fc.property(acyclic, choices, ({ steps, edges }, chosen) => {
        const topology = analyzeWorkflowGraph(steps, edges);
        // A living loop leads to its aggregator whatever happens in its body.
        const closing = topology.slugs.flatMap((from): TopologyEdge[] => {
          const to = topology.iteratorBody(from)?.aggregator;
          return to && topology.ancestors(to).has(from) ? [{ from, to }] : [];
        });
        const isOpen = (e: TopologyEdge) => !e.branch || !Object.hasOwn(chosen, e.from) || chosen[e.from] === e.branch;
        const alive = reachable([...topology.edges.filter(isOpen), ...closing], topology.roots);
        expect(sorted(topology.deadSteps(chosen))).toEqual(sorted(topology.slugs.filter((s) => !alive.has(s))));
      }),
      { numRuns: 2000 },
    );
  });
});
