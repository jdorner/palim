import { describe, expect, test } from "bun:test";
import { type Condition, evaluateCondition } from "./condition";
import { resolveConditionValue } from "./conditionValue";

/** Evaluates a condition on a task payload with these roles. */
async function check(roles: string[], condition: Condition): Promise<boolean> {
  const { tested } = await resolveConditionValue(condition, {
    stepResults: {},
    triggerPayload: { assignees: { roles }, title: "accounting" },
  });
  return evaluateCondition(tested, condition);
}

describe("resolveConditionValue", () => {
  const ref = "{{trigger.payload.assignees.roles}}";

  test("contains compares the elements of a list", async () => {
    expect(await check(["accounting", "hr"], { ref, contains: "accounting" })).toBe(true);
    expect(await check(["accounting-external"], { ref, contains: "accounting" })).toBe(false);
    expect(await check([], { ref, contains: "accounting" })).toBe(false);
  });

  test("contains takes the list of an expression too", async () => {
    const split = '{{split("a,bc", ",")}}';
    expect(await check([], { ref: split, contains: "bc" })).toBe(true);
    expect(await check([], { ref: split, contains: "b" })).toBe(false);
  });

  test("contains searches texts and lists inside a longer text", async () => {
    expect(await check([], { ref: "{{trigger.payload.title}}", contains: "count" })).toBe(true);
    expect(await check(["accounting"], { ref: `Roles: ${ref}`, contains: "count" })).toBe(true);
  });

  test("other operators see a list as JSON text", async () => {
    expect(await check([], { ref, eq: "[]" })).toBe(true);
    expect(await check(["accounting"], { ref, matches: "^accounting$" })).toBe(false);
  });

  test("keeps the text for the run page, and nothing for an unknown path", async () => {
    const ctx = { stepResults: {}, triggerPayload: { roles: ["a"] } };
    const known = { ref: "{{trigger.payload.roles}}", contains: "a" };
    expect(await resolveConditionValue(known, ctx)).toEqual({ text: '["a"]', tested: ["a"] });
    const unknown = { ref: "{{trigger.payload.nope}}", contains: "a" };
    expect(await resolveConditionValue(unknown, ctx)).toEqual({ text: undefined, tested: undefined });
  });
});
