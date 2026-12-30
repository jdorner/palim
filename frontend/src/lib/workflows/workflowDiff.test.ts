import { describe, expect, test } from "bun:test";
import { diffLines, diffWorkflows } from "./workflowDiff";

const base = {
  trigger: { type: "schedule", ref: "daily" },
  steps: {
    a: { type: "agent", prompt: "one\ntwo\nthree", tools: ["bash"] },
    b: { type: "http-request", headers: { Accept: "text/plain" } },
  },
  edges: [{ from: "a", to: "b" }],
};
const show = (lines: { kind: string; text: string }[]) =>
  lines.map((l) => ({ same: " ", added: "+", removed: "-", gap: "…" })[l.kind] + l.text);

describe("diffLines", () => {
  test("marks removed and added lines around the common ones", () => {
    expect(show(diffLines(["a", "b", "c", "d"], ["a", "c", "x", "d"]))).toEqual([" a", "-b", " c", "+x", " d"]);
    expect(show(diffLines([], ["a"]))).toEqual(["+a"]);
    expect(show(diffLines(["a", "a"], ["a"]))).toEqual([" a", "-a"]);
  });
});

describe("diffWorkflows", () => {
  test("names the changed value of a step or the trigger, also a nested one", () => {
    const changes = diffWorkflows(base, {
      ...base,
      trigger: { type: "schedule", ref: "hourly" },
      steps: {
        a: { ...base.steps.a, prompt: "one\n2\nthree" },
        b: { type: "http-request", headers: { Accept: "text/plain", Token: "x" } },
      },
    });
    expect(changes.map((c) => [c.part, c.slug, c.kind, c.fields.map((f) => [f.path, show(f.lines)])])).toEqual([
      ["trigger", undefined, "changed", [["ref", ["-daily", "+hourly"]]]],
      ["step", "a", "changed", [["prompt", [" one", "-two", "+2", " three"]]]],
      ["step", "b", "changed", [["headers.Token", ["+x"]]]],
    ]);
  });

  test("shows everything an added step does, and changed connections", () => {
    const changes = diffWorkflows(base, {
      ...base,
      steps: { a: base.steps.a, c: { type: "agent", prompt: "new" } },
      edges: [{ from: "a", to: "c", branch: "yes" }],
    });
    expect(changes.map((c) => [c.part, c.slug, c.type, c.kind])).toEqual([
      ["step", "c", "agent", "added"],
      ["step", "b", "http-request", "removed"],
      ["edges", undefined, undefined, "changed"],
    ]);
    expect(changes[0]?.fields.map((f) => f.path)).toEqual(["type", "prompt"]);
    expect(show(changes[2]?.fields[0]?.lines ?? [])).toEqual(["+a [yes] → c", "-a → b"].sort().reverse());
  });

  test("leaves out unchanged lines far from a change", () => {
    const text = (last: string) => [...Array.from({ length: 20 }, (_, i) => `line ${i}`), last].join("\n");
    const [change] = diffWorkflows({ description: text("old") }, { description: text("new") });
    expect(show(change?.fields[0]?.lines ?? [])).toEqual(["…", " line 18", " line 19", "-old", "+new"]);
  });

  test("finds nothing when only the order of entries differs", () => {
    const { a, b } = base.steps;
    expect(
      diffWorkflows(base, { ...base, steps: { b, a: { tools: a.tools, prompt: a.prompt, type: a.type } } }),
    ).toEqual([]);
  });
});
