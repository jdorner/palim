/**
 * Compares two versions of a workflow definition for people: per step, the
 * trigger, and the connections, which values changed and how.
 *
 * @module
 */

/** The parts of a raw definition (steps by slug, edges by slug) that are compared. */
export interface ComparableDefinition {
  description?: string;
  trigger?: object;
  steps?: Record<string, object>;
  edges?: Array<{ from: string; to: string; branch?: string }>;
}

/** One line of a text comparison; `gap` stands for left-out unchanged lines. */
export interface DiffLine {
  kind: "same" | "added" | "removed" | "gap";
  text: string;
}

/** One changed value, named by its path within the step or trigger. */
export interface FieldChange {
  path: string;
  lines: DiffLine[];
}

/** A changed part of the workflow. */
export interface WorkflowChange {
  part: "description" | "trigger" | "step" | "edges";
  /** Slug of a step. */
  slug?: string;
  /** Type of a step. */
  type?: string;
  kind: "added" | "removed" | "changed";
  fields: FieldChange[];
}

/** Unchanged lines kept around a change. */
const CONTEXT = 2;
/** Above this many line pairs, texts are shown as replaced as a whole instead of compared line by line. */
const MAX_COMPARED_PAIRS = 1_000_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Compares two JSON values; the order of object members does not matter. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
  );
}

/** Shows a value as lines: text as it is, everything else as indented JSON. */
function toLines(value: unknown): string[] {
  if (value === undefined) return [];
  return (typeof value === "string" ? value : JSON.stringify(value, null, 2)).split("\n");
}

/**
 * Compares two texts line by line.
 *
 * @param before - The old lines
 * @param after - The new lines
 * @returns All lines in order, marked as same, removed, or added
 */
export function diffLines(before: string[], after: string[]): DiffLine[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++;
  }
  const a = before.slice(start, before.length - end);
  const b = after.slice(start, after.length - end);

  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  if (a.length * b.length <= MAX_COMPARED_PAIRS) {
    // Longest common subsequence: common[i][j] is its length for the rests a[i..] and b[j..].
    const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
    for (let x = a.length - 1; x >= 0; x--) {
      for (let y = b.length - 1; y >= 0; y--) {
        common[x]![y] = a[x] === b[y] ? common[x + 1]![y + 1]! + 1 : Math.max(common[x + 1]![y]!, common[x]![y + 1]!);
      }
    }
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) {
        middle.push({ kind: "same", text: a[i]! });
        i++;
        j++;
      } else if (common[i + 1]![j]! >= common[i]![j + 1]!) {
        middle.push({ kind: "removed", text: a[i++]! });
      } else {
        middle.push({ kind: "added", text: b[j++]! });
      }
    }
  }
  while (i < a.length) middle.push({ kind: "removed", text: a[i++]! });
  while (j < b.length) middle.push({ kind: "added", text: b[j++]! });

  const same = (text: string): DiffLine => ({ kind: "same", text });
  return [...before.slice(0, start).map(same), ...middle, ...before.slice(before.length - end).map(same)];
}

/** Leaves out unchanged lines away from any change. */
function withoutFarContext(lines: DiffLine[]): DiffLine[] {
  const near = lines.map((_, i) =>
    lines.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some((l) => l.kind !== "same"),
  );
  const result: DiffLine[] = [];
  for (const [i, line] of lines.entries()) {
    if (near[i]) result.push(line);
    else if (result.at(-1)?.kind !== "gap") result.push({ kind: "gap", text: "" });
  }
  return result;
}

/** Lists the changed values below two values, going into objects both sides have. */
function changedFields(before: unknown, after: unknown, path: string): FieldChange[] {
  if (sameValue(before, after)) return [];
  if (isObject(before) && isObject(after)) {
    return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((key) =>
      changedFields(before[key], after[key], path ? `${path}.${key}` : key),
    );
  }
  return [{ path, lines: withoutFarContext(diffLines(toLines(before), toLines(after))) }];
}

/** Lists the connections of a definition as sorted text lines. */
function edgeLines(definition: ComparableDefinition): string[] {
  return (definition.edges ?? [])
    .map(({ from, to, branch }) => (branch === undefined ? `${from} → ${to}` : `${from} [${branch}] → ${to}`))
    .sort();
}

/**
 * Lists what differs between two definitions of a workflow. A renamed step
 * shows up as one removed and one added step. The name and the group are left
 * out: a version belongs to one name, and the group only sorts the list.
 *
 * @param before - The old definition
 * @param after - The new definition
 * @returns The changes; empty when at most the order of entries differs
 */
export function diffWorkflows(before: ComparableDefinition, after: ComparableDefinition): WorkflowChange[] {
  const changes: WorkflowChange[] = [];
  const description = changedFields(before.description, after.description, "");
  if (description.length > 0) changes.push({ part: "description", kind: "changed", fields: description });
  const trigger = changedFields(before.trigger ?? {}, after.trigger ?? {}, "");
  if (trigger.length > 0) changes.push({ part: "trigger", kind: "changed", fields: trigger });

  const [oldSteps, newSteps] = [before.steps ?? {}, after.steps ?? {}];
  for (const slug of new Set([...Object.keys(newSteps), ...Object.keys(oldSteps)])) {
    const [oldStep, newStep] = [oldSteps[slug], newSteps[slug]];
    const fields = changedFields(oldStep ?? {}, newStep ?? {}, "");
    if (oldStep && newStep && fields.length === 0) continue;
    const { type } = (newStep ?? oldStep) as { type?: string };
    changes.push({ part: "step", slug, type, kind: !oldStep ? "added" : !newStep ? "removed" : "changed", fields });
  }

  const edges = diffLines(edgeLines(before), edgeLines(after)).filter((line) => line.kind !== "same");
  if (edges.length > 0) changes.push({ part: "edges", kind: "changed", fields: [{ path: "", lines: edges }] });
  return changes;
}
