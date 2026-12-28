/**
 * DAG workflow validation.
 *
 * Performs structural and semantic validation on a DAG workflow definition:
 * - Edge reference integrity (from/to exist in steps)
 * - Orphaned step detection (no incoming or outgoing edges in a multi-step graph)
 * - Cycle detection (topological sort)
 * - Root node existence (at least one step with no incoming edges)
 * - Connected graph (all steps reachable from a root)
 * - Forms in the versioned format (portal trigger, human tasks)
 * - No secrets in the steps the engine evaluates itself
 * - No loop inside a loop
 *
 * Pure functions — no I/O, deterministic results.
 *
 * @module
 */

import { maskStringLiterals } from "@shared/templateExpression";
import { analyzeWorkflowGraph } from "@shared/workflowTopology";
import { getTemplateFields } from "./dagTemplateValidation";
import { findJsonSchemaStyle } from "./outputSchemaCompiler";
import type { DagWorkflowDefinition, Edge } from "./schemas";
import { DAG_CF_TYPES } from "./schemas";
import { findFormProblems } from "./workflowForms";

/** Validation error with a human-readable message. */
export interface DagValidationError {
  /** Machine-readable error code. */
  code:
    | "invalid_edge_ref"
    | "cycle_detected"
    | "no_root_nodes"
    | "unreachable_steps"
    | "orphaned_step"
    | "cf_edge_missing_branch"
    | "non_cf_edge_has_branch"
    | "invalid_if_branch"
    | "invalid_case_branch"
    | "invalid_iterator_branch"
    | "cf_node_unconditional_edge"
    | "iterator_missing_aggregator"
    | "aggregator_missing_iterator"
    | "iterator_aggregator_mismatch"
    | "aggregator_unreachable"
    | "invalid_form"
    | "invalid_output_schema"
    | "secret_not_allowed"
    | "nested_iterator";
  /** Human-readable error message. */
  message: string;
}

/** Reports the problems of versioned forms; plain JSON Schemas only get warnings (`getFormWarnings`). */
function validateForms(definition: DagWorkflowDefinition): DagValidationError[] {
  return findFormProblems(definition)
    .filter((p) => p.blocking)
    .map((p) => ({
      code: "invalid_form",
      message: `${p.stepSlug ? `Step "${p.stepSlug}"` : "Trigger"}: ${p.message}`,
    }));
}

/**
 * Reports output schemas written as JSON Schema instead of type hints. They
 * load, but every agent answer fails them at run time.
 */
function validateOutputSchemas(definition: DagWorkflowDefinition): DagValidationError[] {
  const sources: [string, unknown][] = [
    ["Trigger", definition.trigger.outputSchema],
    ...Object.entries(definition.steps).map(([slug, step]): [string, unknown] => [
      `Step "${slug}"`,
      (step as { outputSchema?: unknown }).outputSchema,
    ]),
  ];
  return sources.flatMap(([owner, schema]) =>
    findJsonSchemaStyle(schema).map((message) => ({
      code: "invalid_output_schema" as const,
      message: `${owner} outputSchema: ${message}`,
    })),
  );
}

/** Templated fields of the steps the engine evaluates itself; a human task's form has its own check. */
const ENGINE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  if: ["condition.ref"],
  case: ["match"],
  iterator: ["items"],
  waitFor: ["correlate"],
  humanTask: ["title", "body", "context", "assignees"],
};

/** Matches a `secret.` reference outside a member chain. */
const SECRET_REF = /(?<![A-Za-z0-9_$.])secret\s*\./;

/**
 * Reports secrets in steps the engine evaluates itself. Their values end up in
 * the run record, the log or a task, so the engine never resolves them there.
 */
function validateSecretReferences(definition: DagWorkflowDefinition): DagValidationError[] {
  const steps = Object.entries(definition.steps);
  // Inside such a loop, `secret.x` is a field of the current element.
  if (steps.some(([, step]) => step.type === "iterator" && (step as { as?: string }).as === "secret")) return [];
  return steps.flatMap(([slug, step]) => {
    const checked = ENGINE_FIELDS[step.type];
    if (!checked) return [];
    return getTemplateFields(step)
      .filter(([field]) => checked.some((name) => field === name || field.startsWith(`${name}.`)))
      .filter(([, text]) =>
        [...text.matchAll(/\{\{([^}]+)\}\}/g)].some(([, expr]) => SECRET_REF.test(maskStringLiterals(expr!))),
      )
      .map(([field]) => ({
        code: "secret_not_allowed" as const,
        message: `Step "${slug}": ${field} must not use "secret", its value would be visible in the run, the log or the task`,
      }));
  });
}

/**
 * Validates a DAG workflow definition.
 *
 * Performs all structural checks: edge reference integrity, cycle detection,
 * root node existence, and connected graph validation. Also checks versioned
 * forms, output schemas and secret references, so every caller refuses a
 * workflow whose form, agent answer or condition cannot work.
 *
 * @param definition - The parsed DAG workflow definition (already schema-validated)
 * @returns Array of validation errors (empty means valid)
 */
export function validateDag(definition: DagWorkflowDefinition): DagValidationError[] {
  const errors = [
    ...validateForms(definition),
    ...validateOutputSchemas(definition),
    ...validateSecretReferences(definition),
  ];
  const { steps, edges } = definition;
  const slugs = new Set(Object.keys(steps));

  // Single-step workflows with no edges are valid (just a root that's also a terminal)
  if (slugs.size === 1 && edges.length === 0) {
    return errors;
  }

  // 1. Edge reference integrity
  for (const edge of edges) {
    if (!slugs.has(edge.from)) {
      errors.push({
        code: "invalid_edge_ref",
        message: `Edge references non-existent step "${edge.from}" in "from" field`,
      });
    }
    if (!slugs.has(edge.to)) {
      errors.push({
        code: "invalid_edge_ref",
        message: `Edge references non-existent step "${edge.to}" in "to" field`,
      });
    }
  }

  // If there are reference errors, skip further validation (graph is malformed)
  if (errors.length > 0) return errors;

  // 2. Orphaned step detection: in a multi-step workflow every step must
  // participate in at least one edge. A lone orphan technically qualifies as a
  // root node (no incoming edges), so it survives the reachability check below;
  // this explicit pass is what catches it.
  const touched = new Set<string>();
  for (const edge of edges) {
    touched.add(edge.from);
    touched.add(edge.to);
  }
  for (const slug of slugs) {
    if (!touched.has(slug)) {
      errors.push({
        code: "orphaned_step",
        message: `Step "${slug}" is not connected to any other step (no incoming or outgoing edges)`,
      });
    }
  }
  if (errors.length > 0) return errors;

  // 3. Cycle detection via topological sort (Kahn's algorithm)
  const cycleErrors = detectCycles(slugs, edges);
  errors.push(...cycleErrors);

  // If there are cycles, skip connectivity check (would be misleading)
  if (cycleErrors.length > 0) return errors;

  errors.push(...findNestedIterators(definition));

  // 4. Root node existence
  const incomingEdges = new Map<string, Edge[]>();
  for (const slug of slugs) {
    incomingEdges.set(slug, []);
  }
  for (const edge of edges) {
    incomingEdges.get(edge.to)!.push(edge);
  }

  const rootNodes = [...slugs].filter((slug) => incomingEdges.get(slug)!.length === 0);
  if (rootNodes.length === 0) {
    errors.push({
      code: "no_root_nodes",
      message:
        "Workflow has no root nodes (every step has at least one incoming edge, implying a cycle or missing entry point)",
    });
    return errors;
  }

  // 5. Connected graph (all steps reachable from a root)
  const reachable = new Set<string>();
  const outgoing = new Map<string, string[]>();
  for (const slug of slugs) {
    outgoing.set(slug, []);
  }
  for (const edge of edges) {
    outgoing.get(edge.from)!.push(edge.to);
  }

  const queue = [...rootNodes];
  for (const node of queue) {
    if (reachable.has(node)) continue;
    reachable.add(node);
    for (const successor of outgoing.get(node)!) {
      if (!reachable.has(successor)) {
        queue.push(successor);
      }
    }
  }

  const unreachable = [...slugs].filter((slug) => !reachable.has(slug));
  if (unreachable.length > 0) {
    errors.push({
      code: "unreachable_steps",
      message: `Steps not reachable from any root node: ${unreachable.join(", ")}`,
    });
  }

  return errors;
}

/**
 * Validates control flow edge rules.
 *
 * - CF nodes (`if`/`case`) must have ONLY branch-labeled outgoing edges
 * - Non-CF nodes must NOT have branch-labeled outgoing edges
 * - `if` nodes: branch values restricted to "then" and "else"
 * - `case` nodes: branch values restricted to declared paths keys, the `default` key, and "default"
 *
 * @param definition - The parsed DAG workflow definition
 * @returns Array of CF-edge validation errors (empty means valid)
 */
export function validateCfEdges(definition: DagWorkflowDefinition): DagValidationError[] {
  const errors: DagValidationError[] = [];
  const { steps, edges } = definition;

  // Group outgoing edges by source step
  const outgoingEdges = new Map<string, Edge[]>();
  for (const slug of Object.keys(steps)) {
    outgoingEdges.set(slug, []);
  }
  for (const edge of edges) {
    if (outgoingEdges.has(edge.from)) {
      outgoingEdges.get(edge.from)!.push(edge);
    }
  }

  for (const [slug, stepDef] of Object.entries(steps)) {
    const isCf = DAG_CF_TYPES.has(stepDef.type);
    const outEdges = outgoingEdges.get(slug) ?? [];

    if (isCf) {
      // CF nodes must have only branch-labeled edges
      for (const edge of outEdges) {
        if (!edge.branch) {
          errors.push({
            code: "cf_node_unconditional_edge",
            message: `CF node "${slug}" (type: ${stepDef.type}) has an outgoing edge to "${edge.to}" without a "branch" property`,
          });
        }
      }

      // Validate branch values
      if (stepDef.type === "if") {
        const validBranches = new Set(["then", "else"]);
        for (const edge of outEdges) {
          if (edge.branch && !validBranches.has(edge.branch)) {
            errors.push({
              code: "invalid_if_branch",
              message: `If node "${slug}" has edge to "${edge.to}" with invalid branch "${edge.branch}" (must be "then" or "else")`,
            });
          }
        }
      } else if (stepDef.type === "case") {
        const caseStep = stepDef as { type: "case"; paths: string[]; default?: string };
        // `default` names the fallback branch; a literal "default" branch is accepted too.
        const validBranches = new Set([...caseStep.paths, ...(caseStep.default ? [caseStep.default] : []), "default"]);
        for (const edge of outEdges) {
          if (edge.branch && !validBranches.has(edge.branch)) {
            errors.push({
              code: "invalid_case_branch",
              message: `Case node "${slug}" has edge to "${edge.to}" with invalid branch "${edge.branch}" (valid: ${[...validBranches].join(", ")})`,
            });
          }
        }
      } else if (stepDef.type === "iterator") {
        const validBranches = new Set(["each"]);
        for (const edge of outEdges) {
          if (edge.branch && !validBranches.has(edge.branch)) {
            errors.push({
              code: "invalid_iterator_branch",
              message: `Iterator node "${slug}" has edge to "${edge.to}" with invalid branch "${edge.branch}" (must be "each")`,
            });
          }
        }
      }
    } else {
      // Non-CF nodes must not have branch-labeled edges
      for (const edge of outEdges) {
        if (edge.branch) {
          errors.push({
            code: "non_cf_edge_has_branch",
            message: `Non-CF step "${slug}" (type: ${stepDef.type}) has an outgoing edge to "${edge.to}" with a "branch" property (only CF nodes may use branch edges)`,
          });
        }
      }
    }
  }

  return errors;
}

/**
 * Reports iterators inside the body of another one. A step has one loop
 * variable, so the inner steps would read the outer loop's element.
 *
 * @param definition - The workflow definition (its edges refer to known steps)
 * @returns One error per inner iterator
 */
function findNestedIterators(definition: DagWorkflowDefinition): DagValidationError[] {
  const topology = analyzeWorkflowGraph(definition.steps, definition.edges);
  return topology.slugs.flatMap((slug) => {
    const outer = topology.typeOf(slug) === "iterator" ? topology.enclosingIterator(slug) : undefined;
    if (outer === undefined) return [];
    return [
      {
        code: "nested_iterator" as const,
        message: `Iterator "${slug}" is inside the loop "${outer}"; loops inside loops are not supported. Use one loop over all inner elements, e.g. "items": "{{ flatten(pluck(<outer list>, '<field with the inner list>')) }}"`,
      },
    ];
  });
}

/**
 * Detects cycles in the graph using Kahn's algorithm (topological sort).
 *
 * @param slugs - Set of all step slugs
 * @param edges - Array of edges
 * @returns Array of validation errors (empty if no cycles)
 */
function detectCycles(slugs: Set<string>, edges: Edge[]): DagValidationError[] {
  // Build in-degree map and adjacency list
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  for (const slug of slugs) {
    inDegree.set(slug, 0);
    adjacency.set(slug, []);
  }
  for (const edge of edges) {
    adjacency.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  // Kahn's algorithm
  const queue: string[] = [];
  for (const [slug, degree] of inDegree) {
    if (degree === 0) queue.push(slug);
  }

  let processed = 0;
  while (queue.length > 0) {
    const current = queue.shift()!;
    processed++;
    for (const neighbor of adjacency.get(current)!) {
      const newDegree = inDegree.get(neighbor)! - 1;
      inDegree.set(neighbor, newDegree);
      if (newDegree === 0) queue.push(neighbor);
    }
  }

  if (processed < slugs.size) {
    // Find the nodes involved in cycles (those with remaining in-degree > 0)
    const cycleNodes = [...inDegree.entries()].filter(([, degree]) => degree > 0).map(([slug]) => slug);
    return [
      {
        code: "cycle_detected",
        message: `Workflow graph contains a cycle involving steps: ${cycleNodes.join(", ")}`,
      },
    ];
  }

  return [];
}

/**
 * Validates iterator/aggregator pairing rules.
 *
 * With the single-reference model, only the aggregator carries the `iterator`
 * field. Validation checks:
 * - Every aggregator references an existing iterator slug of type `iterator`
 * - Every iterator has exactly one aggregator referencing it
 * - The aggregator is reachable from its paired iterator
 *
 * @param definition - The parsed DAG workflow definition
 * @returns Array of pairing validation errors (empty means valid)
 */
export function validateIteratorPairing(definition: DagWorkflowDefinition): DagValidationError[] {
  const errors: DagValidationError[] = [];
  const { steps, edges } = definition;

  const topology = analyzeWorkflowGraph(steps, edges);

  // Collect iterators and aggregators
  const iteratorSlugs = new Set<string>();
  const aggregators = new Map<string, { iterator: string }>();

  for (const [slug, stepDef] of Object.entries(steps)) {
    if (stepDef.type === "iterator") {
      iteratorSlugs.add(slug);
    } else if (stepDef.type === "aggregator") {
      const agg = stepDef as { type: "aggregator"; iterator: string };
      aggregators.set(slug, { iterator: agg.iterator });
    }
  }

  // Track which iterators are referenced by an aggregator
  const referencedIterators = new Map<string, string>();

  // Validate each aggregator
  for (const [aggSlug, aggDef] of aggregators) {
    const iterSlug = aggDef.iterator;

    if (!steps[iterSlug]) {
      errors.push({
        code: "aggregator_missing_iterator",
        message: `Aggregator "${aggSlug}" references iterator "${iterSlug}" which does not exist`,
      });
      continue;
    }

    if (steps[iterSlug]!.type !== "iterator") {
      errors.push({
        code: "aggregator_missing_iterator",
        message: `Aggregator "${aggSlug}" references "${iterSlug}" which is not an iterator (type: ${steps[iterSlug]!.type})`,
      });
      continue;
    }

    // Check for duplicate references
    if (referencedIterators.has(iterSlug)) {
      errors.push({
        code: "iterator_aggregator_mismatch",
        message: `Iterator "${iterSlug}" is referenced by multiple aggregators: "${referencedIterators.get(iterSlug)}" and "${aggSlug}"`,
      });
    } else {
      referencedIterators.set(iterSlug, aggSlug);
    }

    if (!topology.ancestors(aggSlug).has(iterSlug)) {
      errors.push({
        code: "aggregator_unreachable",
        message: `Aggregator "${aggSlug}" is not reachable from its paired iterator "${iterSlug}"`,
      });
    }
  }

  // Every iterator must have an aggregator
  for (const iterSlug of iteratorSlugs) {
    if (!referencedIterators.has(iterSlug)) {
      errors.push({
        code: "iterator_missing_aggregator",
        message: `Iterator "${iterSlug}" has no aggregator referencing it`,
      });
    }
  }

  return errors;
}
