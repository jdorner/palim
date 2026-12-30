/**
 * Load-time validation for DAG workflow template expressions.
 *
 * Performs a dry-run check of all `{{...}}` placeholders in step fields against
 * the workflow's DAG structure. Validates:
 *
 * 1. Step slug references exist in the workflow
 * 2. Steps only reference results from ancestor steps (no forward/non-ancestor references)
 * 3. Expression syntax matches known prefixes (trigger, steps, env, secret, var)
 * 4. Environment variable names are on the allowlist
 * 5. Secret keys exist in the vault (optional, only if resolver provided)
 * 6. Variable keys exist in the variable store (optional, only if resolver provided)
 *
 * @module
 */

import { workflowConsumer } from "@shared/consumers";
import { bitwiseOperatorHint, findBitwiseOperator, isPlainPath, maskStringLiterals } from "@shared/templateExpression";
import { TEMPLATE_FUNCTION_NAMES } from "@shared/templateFunctions";
import {
  DEFAULT_ENV_ALLOWLIST,
  type OutputSchema,
  type OutputSchemas,
  RUN_TEMPLATE_FIELDS,
  resolveIteratorItemSchema,
  unwrapArrayItems,
  walkSchemaPath,
} from "@shared/workflows";
import justin from "subscript/justin";
import { definitionTopology } from "./definitionTopology";
import type { DagIfStep, DagStepDef, DagWorkflowDefinition } from "./schemas";
import { findHyphenatedStepRefs, quoteHyphenatedStepRefs } from "./stepRefs";
import type { TemplateSecretResolver } from "./template";
import { findMutatingOperator, mutatingOperatorHint, referencesForbiddenKey } from "./templateEval";

/**
 * A single template validation warning.
 */
export interface TemplateWarning {
  /** The step slug where the issue was found. */
  stepSlug: string;
  /** The field containing the expression (e.g. "prompt", "condition.ref"). */
  field: string;
  /** Human-readable description of the issue. */
  message: string;
  /**
   * Set when the issue is a connection whose consumers do not allow the
   * workflow: the UI offers to add `consumer` to the connection's consumers.
   */
  allowConsumer?: { connection: string; consumer: string };
}

/**
 * Options for template validation.
 */
export interface TemplateValidationOptions {
  /** Secret resolver for checking key existence. If omitted, secret checks are skipped. */
  secretStore?: TemplateSecretResolver;
  /** The workflow name used as consumer identity for secret resolution. */
  workflowName?: string;
  /** Variable resolver for existence checks. If omitted, variable-existence checks are skipped. */
  variableStore?: { has(key: string): boolean };
  /**
   * Resolves the canonical (JSON Schema) Output_Schema for a step slug in the
   * current workflow scope, or null when the step has no resolvable schema.
   * Injected so the validator and the detail API share one resolution.
   */
  resolveStepOutputSchema?: (slug: string) => OutputSchema | null;
  /**
   * Resolves the canonical (JSON Schema) Output_Schema for the trigger in the
   * current workflow scope, or null when the trigger has no resolvable schema.
   * Injected so the validator and the detail API share one resolution.
   */
  resolveTriggerOutputSchema?: () => OutputSchema | null;
  /**
   * Whether a step type may reference its own result inside an iterator body
   * (the handler's `selfReference` flag). When provided, a self-reference from
   * any other step type warns, because it is unresolved on the first pass. When
   * omitted (e.g. no step-type registry available), that check is skipped.
   */
  allowsSelfReference?: (stepType: string) => boolean;
  /**
   * The own result fields a step has already set when the given template field
   * is resolved (the handler's `resolvedSelfFields`). A self-reference to one of
   * them is valid outside an iterator body; when omitted, every self-reference
   * outside an iterator body warns.
   */
  resolvedSelfFields?: (step: DagStepDef, field: string) => string[];
}

/** Regex matching `{{...}}` template expressions. */
const TEMPLATE_PATTERN = /\{\{([^}]+)\}\}/g;

/** Known expression prefixes. */
const KNOWN_PREFIXES = new Set(["trigger", "steps", "env", "secret", "var", "run"]);

let _envAllowlist: Set<string> | undefined;

function getEnvAllowlist(): Set<string> {
  if (_envAllowlist) return _envAllowlist;
  _envAllowlist = new Set(DEFAULT_ENV_ALLOWLIST);
  const extra = process.env.WORKFLOW_ENV_ALLOWLIST;
  if (extra) {
    for (const name of extra.split(",")) {
      const trimmed = name.trim();
      if (trimmed) _envAllowlist.add(trimmed);
    }
  }
  return _envAllowlist;
}

/**
 * Extract all template-bearing fields from a DAG step definition.
 *
 * Custom / emit / waitFor steps are scanned recursively: string values nested
 * in objects and arrays (e.g. `http-request` headers or `set-variables`
 * entries) are reported under their dotted path (e.g. `variables.0.value`).
 *
 * Shared with the global-variable reference scan so a reference is detected in
 * exactly the fields validated here.
 *
 * Only string values are reported, so an unvalidated step (the workflow design
 * eval reads written files as they are) does not break the callers.
 *
 * @param step - The DAG step definition (no slug field)
 * @returns Array of [fieldName, fieldValue] pairs that may contain templates
 */
export function getTemplateFields(step: DagStepDef): [string, string][] {
  const fields: [string, string][] = [];
  if (step.type === "agent") {
    const prompt: unknown = (step as { prompt?: unknown }).prompt;
    if (typeof prompt === "string") fields.push(["prompt", prompt]);
  } else if (step.type === "if") {
    const ref: unknown = (step as { condition?: { ref?: unknown } }).condition?.ref;
    if (typeof ref === "string" && ref) fields.push(["condition.ref", ref]);
  } else if (step.type === "case") {
    const match: unknown = (step as { match?: unknown }).match;
    if (typeof match === "string" && match) fields.push(["match", match]);
  } else {
    // Custom / emit / waitFor: scan all string values in the config, recursively
    const { type: _t, outputSchema: _os, ...config } = step as Record<string, unknown>;
    for (const [key, value] of Object.entries(config)) {
      collectStringFields(key, value, fields);
    }
  }
  return fields;
}

/**
 * Recursively collects string values nested in objects and arrays.
 *
 * @param path - The dotted path of `value`
 * @param value - The value to scan
 * @param out - Accumulator for [path, string] pairs
 */
function collectStringFields(path: string, value: unknown, out: [string, string][]): void {
  if (typeof value === "string") {
    out.push([path, value]);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => {
      collectStringFields(`${path}.${i}`, item, out);
    });
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      collectStringFields(`${path}.${key}`, item, out);
    }
  }
}

/** The iterator whose body a step belongs to. */
interface EnclosingIterator {
  /** The loop variable name (the iterator's `as`, default "item"). */
  as: string;
  /** The iterator's raw `items` expression. */
  items: string;
}

/**
 * Finds the iterator whose body contains a step (see `iteratorBody` in
 * `shared/workflowTopology.ts`, the same body the runtime binds the loop variable in).
 *
 * @param slug - The step to locate
 * @param definition - The workflow definition
 * @returns The enclosing iterator, or `null` when the step is not in an iterator body
 */
function findEnclosingIterator(slug: string, definition: DagWorkflowDefinition): EnclosingIterator | null {
  const iterSlug = definitionTopology(definition).enclosingIterator(slug);
  if (iterSlug === undefined) return null;
  const iterDef = definition.steps[iterSlug] as { items: string; as?: string };
  return { as: iterDef.as ?? "item", items: iterDef.items };
}

/** Literal keywords and operators that the identifier scan must not treat as paths. */
const EXPRESSION_KEYWORDS = new Set(["true", "false", "null", "undefined", "in", "of", "typeof", "void"]);

/** Matches a `secret.` / `env.` namespace reference outside a member chain. */
const GUARDED_NAMESPACE_REF = /(?<![A-Za-z0-9_$.])(secret|env)\s*\./;

/**
 * Parses an expression with the evaluator's grammar to catch syntax errors
 * (e.g. a dangling operator in `a +`) at load time.
 *
 * @param expr - The trimmed expression text (without braces)
 * @param slugs - The workflow's step slugs (hyphenated ones are quoted first, like the evaluator does)
 * @returns The parser's error message, or null when the expression parses
 */
function checkExpressionSyntax(expr: string, slugs: Iterable<string>): string | null {
  try {
    justin(quoteHyphenatedStepRefs(expr, slugs));
    return null;
  } catch (err) {
    return (err instanceof Error ? err.message : String(err)).split("\n")[0]!;
  }
}

/** Matches a function-call head: `name(` where `name` is an identifier. */
const CALL_HEAD = /([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g;

/**
 * Decomposition of a template expression for validation.
 */
interface ExprDecomposition {
  /** Namespace path references to validate against scope rules (e.g. "image.dataUrl"). */
  pathRefs: string[];
  /** Function names invoked in the expression. */
  functionNames: string[];
}

/**
 * Decompose a (function-call) expression into the namespace path references it
 * uses and the function names it calls. Used so the validator can accept
 * function syntax like `stripDataUri(image.dataUrl)` while still validating the
 * argument path (`image.dataUrl`) under the normal namespace rules.
 *
 * The extraction is lexical and conservative: it pulls out identifier chains
 * (dot-paths) that are NOT immediately followed by `(` (those are function
 * names), and collects the function names separately. String and numeric
 * literals are ignored.
 *
 * `steps.<slug>` references naming a known hyphenated slug (`steps.fetch-mails`)
 * are extracted whole first, mirroring the evaluator, which quotes them.
 *
 * @param expr - The trimmed expression text (without braces)
 * @param slugs - The workflow's step slugs
 * @returns The extracted path references and function names
 */
function decomposeExpression(expr: string, slugs: Iterable<string>): ExprDecomposition {
  const functionNames: string[] = [];
  for (let m = CALL_HEAD.exec(expr); m !== null; m = CALL_HEAD.exec(expr)) {
    functionNames.push(m[1]!);
  }
  const fnSet = new Set(functionNames);

  // Extract hyphenated step references, then blank them out (same length).
  const pathRefs: string[] = [];
  let masked = expr;
  for (const ref of findHyphenatedStepRefs(expr, slugs)) {
    pathRefs.push(expr.slice(ref.start, ref.pathEnd));
    masked = masked.slice(0, ref.start) + " ".repeat(ref.pathEnd - ref.start) + masked.slice(ref.pathEnd);
  }

  // Strip string literals so their contents are not mistaken for paths.
  const withoutStrings = maskStringLiterals(masked);

  // Extract identifier dot-paths.
  const PATH = /[A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z0-9_$]+)*/g;
  for (let m = PATH.exec(withoutStrings); m !== null; m = PATH.exec(withoutStrings)) {
    const token = m[0]!;
    const head = token.split(".")[0]!;
    // Skip the tail of a numeric literal (`1.5e3` yields `e3`) and keywords.
    if (m.index > 0 && /[0-9.]/.test(withoutStrings[m.index - 1]!)) continue;
    if (EXPRESSION_KEYWORDS.has(token)) continue;
    // Skip pure function-name references (e.g. "stripDataUri" with no dot path).
    if (fnSet.has(token)) continue;
    // A bare identifier that is a function name (followed by `(`) is not a path.
    if (fnSet.has(head) && !token.includes(".")) continue;
    pathRefs.push(token);
  }

  return { pathRefs, functionNames };
}

/** One `{{...}}` placeholder of a template field, decomposed. */
export interface TemplateReference {
  /** The trimmed expression text (without braces). */
  expr: string;
  /** True when the expression is a single dot-path (no operators, calls, or literals). */
  plain: boolean;
  /** The path references the expression uses (the expression itself when `plain`). */
  pathRefs: string[];
}

/**
 * Lists the placeholders of a template string with the path references each
 * one uses. The decomposition is the validator's own, so other checks read
 * references exactly as {@link validateDagWorkflowTemplates} does.
 *
 * @param text - A template field value
 * @param slugs - The workflow's step slugs (hyphenated `steps.<slug>` references are kept whole)
 * @returns One entry per placeholder, in order
 */
export function templateReferences(text: string, slugs: Iterable<string>): TemplateReference[] {
  const slugList = [...slugs];
  const refs: TemplateReference[] = [];
  for (const match of text.matchAll(TEMPLATE_PATTERN)) {
    const expr = match[1]!.trim();
    const plain = isPlainPath(expr);
    refs.push({ expr, plain, pathRefs: plain ? [expr] : decomposeExpression(expr, slugList).pathRefs });
  }
  return refs;
}

/**
 * Warns about an `if` step that tests a list with `matches` or `in`, which see
 * the list's JSON text instead of its elements.
 *
 * @param slug - The step's slug
 * @param step - The step
 * @param isList - Whether a `ref` is known to yield a list
 * @returns The warning, or null when the condition is fine or the value is not known to be a list
 */
function listAsTextWarning(slug: string, step: DagStepDef, isList: (ref: string) => boolean): TemplateWarning | null {
  if (step.type !== "if") return null;
  const { condition } = step as DagIfStep;
  const operator = (["matches", "in"] as const).find((key) => condition[key] !== undefined);
  if (!operator || !isList(condition.ref)) return null;
  return {
    stepSlug: slug,
    field: `condition.${operator}`,
    message: `"${condition.ref}" is a list, but "${operator}" compares its JSON text, e.g. ["a","b"]. To check whether the list has an element, use "contains".`,
  };
}

/**
 * Validate all template expressions in a DAG workflow definition.
 *
 * @param definition - The validated DAG workflow definition
 * @param options - Optional validation settings (secret store, workflow name)
 * @returns Array of template warnings (empty means valid)
 */
export async function validateDagWorkflowTemplates(
  definition: DagWorkflowDefinition,
  options: TemplateValidationOptions = {},
): Promise<TemplateWarning[]> {
  const warnings: TemplateWarning[] = [];
  const {
    secretStore,
    workflowName,
    variableStore,
    resolveStepOutputSchema,
    resolveTriggerOutputSchema,
    allowsSelfReference,
    resolvedSelfFields,
  } = options;

  const slugs = new Set(Object.keys(definition.steps));
  // Resolved schemas for iterator loop-variable checks (needs a step resolver).
  const iterationSchemas: OutputSchemas | null = resolveStepOutputSchema
    ? {
        trigger: resolveTriggerOutputSchema?.() ?? null,
        steps: Object.fromEntries(
          [...slugs].flatMap((s) => {
            const schema = resolveStepOutputSchema(s);
            return schema ? [[s, schema]] : [];
          }),
        ),
      }
    : null;
  const topology = definitionTopology(definition);

  // An iterator alias named like a built-in function hides that function in
  // the iterator body (the alias wins at runtime).
  for (const [slug, step] of Object.entries(definition.steps)) {
    if (step.type !== "iterator") continue;
    const alias = (step as { as?: string }).as;
    if (alias && TEMPLATE_FUNCTION_NAMES.has(alias)) {
      warnings.push({
        stepSlug: slug,
        field: "as",
        message: `Loop variable "${alias}" has the name of a template function, which it hides inside the iterator body - choose another name`,
      });
    }
  }

  for (const [slug, step] of Object.entries(definition.steps)) {
    const fields = getTemplateFields(step);

    // Compute iteration-scoped prefixes: if this step is inside an iterator body,
    // the iterator's `as` variable (e.g. "image") and "itemIndex" are valid prefixes.
    const iterator = findEnclosingIterator(slug, definition);
    const iterPrefixes = new Set(iterator ? [iterator.as, "itemIndex"] : []);
    // Element schema of the iterated array, when the iterator's `items` names a
    // step result or trigger payload path with a known array schema.
    const itemSchema =
      iterator && iterationSchemas ? resolveIteratorItemSchema(iterationSchemas, iterator.items) : null;

    const listWarning = listAsTextWarning(slug, step, (ref) => {
      if (iterationSchemas && resolveIteratorItemSchema(iterationSchemas, ref) !== null) return true;
      const path = ref.replace(/^\s*\{\{\s*|\s*\}\}\s*$/g, "").split(".");
      if (!iterator || !itemSchema || path[0] !== iterator.as) return false;
      const walked = walkSchemaPath(itemSchema, path.slice(1));
      return walked.resolved && unwrapArrayItems(walked.node ?? null) !== null;
    });
    if (listWarning) warnings.push(listWarning);

    for (const [fieldName, fieldValue] of fields) {
      TEMPLATE_PATTERN.lastIndex = 0;
      const reported = new Set<string>();

      for (let match = TEMPLATE_PATTERN.exec(fieldValue); match !== null; match = TEMPLATE_PATTERN.exec(fieldValue)) {
        const expr = match[1]!.trim();
        if (reported.has(expr)) continue;
        reported.add(expr);

        // Sandbox guard: reject prototype-chain / constructor escape keys.
        if (referencesForbiddenKey(expr)) {
          warnings.push({
            stepSlug: slug,
            field: fieldName,
            message: `Forbidden key reference in "{{${expr}}}"`,
          });
          continue;
        }

        // Decompose an expression (operators, calls, literals) into the path
        // references it uses and the functions it calls. A plain dot-path -
        // including a malformed one like `var.A.` - is validated literally as a
        // single path so its malformation is still reported exactly as before.
        const isExpression = !isPlainPath(expr);
        if (isExpression) {
          const syntaxError = checkExpressionSyntax(expr, slugs);
          if (syntaxError) {
            warnings.push({
              stepSlug: slug,
              field: fieldName,
              message: `Invalid expression "{{${expr}}}": ${syntaxError}`,
            });
            continue;
          }
          const mutating = findMutatingOperator(quoteHyphenatedStepRefs(expr, slugs));
          if (mutating) {
            warnings.push({
              stepSlug: slug,
              field: fieldName,
              message: `Unsupported operator in "{{${expr}}}": ${mutatingOperatorHint(mutating)}`,
            });
            continue;
          }
          const bitwise = findBitwiseOperator(expr);
          if (bitwise) {
            warnings.push({
              stepSlug: slug,
              field: fieldName,
              message: `Unsupported operator in "{{${expr}}}": ${bitwiseOperatorHint(bitwise)}`,
            });
            continue;
          }
          const guarded = GUARDED_NAMESPACE_REF.exec(maskStringLiterals(expr));
          if (guarded) {
            warnings.push({
              stepSlug: slug,
              field: fieldName,
              message: `"${guarded[1]}" cannot be used inside an expression, only as a plain {{${guarded[1]}.<NAME>}} reference: "{{${expr}}}"`,
            });
            continue;
          }
        }
        const { pathRefs, functionNames } = isExpression
          ? decomposeExpression(expr, slugs)
          : { pathRefs: [expr], functionNames: [] };

        // Validate any called functions against the built-in registry.
        for (const fnName of functionNames) {
          if (!TEMPLATE_FUNCTION_NAMES.has(fnName)) {
            warnings.push({
              stepSlug: slug,
              field: fieldName,
              message: `Unknown function "${fnName}" in "{{${expr}}}"`,
            });
          }
        }

        // Validate each extracted path reference under the namespace rules.
        for (const refExpr of pathRefs) {
          const parts = refExpr.split(".");
          const prefix = parts[0];

          if (!prefix || (!KNOWN_PREFIXES.has(prefix) && !iterPrefixes.has(prefix))) {
            warnings.push({
              stepSlug: slug,
              field: fieldName,
              message: `Unknown expression prefix "${prefix}" in "{{${expr}}}"`,
            });
            continue;
          }

          // Path-existence check: `{{<as>.<path>}}` against the iterated array's
          // element schema. Silent when the element schema is unknown.
          if (iterator && prefix === iterator.as && parts.length > 1 && itemSchema) {
            if (!walkSchemaPath(itemSchema, parts.slice(1)).resolved) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Reference to unknown field "${parts.slice(1).join(".")}" on "${prefix}" (an element of ${iterator.items.replace(/^\s*\{\{\s*|\s*\}\}\s*$/g, "")}) in "{{${expr}}}"`,
              });
            }
            continue;
          }

          if (prefix === "trigger") {
            if (parts.length < 2 || parts[1] !== "payload") {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Invalid trigger expression "{{${expr}}}" - expected "trigger.payload" or "trigger.payload.<path>"`,
              });
              continue;
            }

            // Path-existence check: `{{trigger.payload.<path>}}`. Suppressed
            // when no resolver is provided. When the trigger has no schema
            // (no built-in for its type and no explicit `outputSchema`), the
            // path cannot exist, so it warns. A present-but-malformed schema is
            // NOT treated as absent - the walker decides whether the path resolves.
            if (parts.length > 2 && resolveTriggerOutputSchema) {
              const schema = resolveTriggerOutputSchema();
              const dotPath = parts.slice(2);
              if (schema === null || schema === undefined) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Reference to unknown payload path "${dotPath.join(".")}" in "{{${expr}}}" - the ${definition.trigger.type} trigger declares no output schema`,
                });
              } else if (!walkSchemaPath(schema, dotPath).resolved) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Reference to unknown payload path "${dotPath.join(".")}" on the trigger in "{{${expr}}}"`,
                });
              }
            }
            continue;
          }

          if (prefix === "steps") {
            if (parts.length < 3) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Incomplete steps expression "{{${expr}}}" - expected "steps.<slug>.result[.<path>]"`,
              });
              continue;
            }

            const referencedSlug = parts[1]!;
            const accessor = parts[2];

            if (!slugs.has(referencedSlug)) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `References unknown step slug "${referencedSlug}" in "{{${expr}}}"`,
              });
              continue;
            }

            // For result references, the referenced step must run before this one
            // AND be guaranteed to have run. Two distinct failure modes:
            //   - not an ancestor at all: the result is never available here;
            //   - an ancestor but not a dominator: the referenced step sits on a
            //     conditional branch (if/case) that may be skipped, so its result
            //     is only available when that branch is taken. This is exactly the
            //     case that slipped through before and blew up at runtime with
            //     "Unknown step slug in template" on a join node. Config is static
            //     (always present), so this only applies to result references.
            // A self-reference reads the step's previous result, which only
            // exists inside an iterator body (from the previous pass). Elsewhere
            // the step runs once per run, so there is never a previous result -
            // except for fields the step has already set in this execution
            // (e.g. set-variables entries above the referencing one).
            if (accessor === "result" && referencedSlug === slug && iterPrefixes.size === 0) {
              const field = parts[3];
              if (field === undefined || !resolvedSelfFields?.(step, fieldName).includes(field)) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Self-reference "{{${expr}}}" outside an iterator body - there is no previous result (set-variables uses the zero value; only entries above this one are set)`,
                });
              }
              continue;
            }

            // Only step types that define a first-pass value (e.g. set-variables'
            // zero values) can self-reference; for any other type the reference
            // is left unresolved on the first pass.
            if (
              accessor === "result" &&
              referencedSlug === slug &&
              allowsSelfReference &&
              !allowsSelfReference(step.type)
            ) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Self-reference "{{${expr}}}" is only supported by step types like set-variables - step type "${step.type}" has no result on the first iterator pass`,
              });
              continue;
            }

            if (accessor === "result" && referencedSlug !== slug) {
              if (!topology.ancestors(slug).has(referencedSlug)) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Reference to step "${referencedSlug}" in "{{${expr}}}" is not an ancestor - its result may not be available`,
                });
                continue;
              }
              if (!topology.dominators(slug).has(referencedSlug)) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Reference to step "${referencedSlug}" in "{{${expr}}}" is on a conditional branch that may be skipped - its result may not be available`,
                });
                continue;
              }
            }

            if (accessor !== "result" && accessor !== "config") {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Invalid step accessor "${accessor}" in "{{${expr}}}" - only "result" and "config" are supported`,
              });
              continue;
            }

            // Path-existence check: `{{steps.<slug>.result.<path>}}`. Runs only
            // after the ancestor/dominator checks above pass (they `continue` on
            // failure, so we never reach here for those). Additive and
            // schema-dependent; suppressed when no resolver is provided or it
            // returns null/undefined. A present-but-malformed schema is NOT
            // treated as absent - the walker decides whether the path resolves.
            if (accessor === "result" && parts.length > 3 && resolveStepOutputSchema) {
              const schema = resolveStepOutputSchema(referencedSlug);
              if (schema !== null && schema !== undefined) {
                const dotPath = parts.slice(3);
                if (!walkSchemaPath(schema, dotPath).resolved) {
                  warnings.push({
                    stepSlug: slug,
                    field: fieldName,
                    message: `Reference to unknown result path "${dotPath.join(".")}" on step "${referencedSlug}" in "{{${expr}}}"`,
                  });
                }
              }
            }
            continue;
          }

          if (prefix === "run") {
            if (parts.length !== 2 || !(RUN_TEMPLATE_FIELDS as readonly string[]).includes(parts[1]!)) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Invalid run expression "{{${expr}}}" - expected one of ${RUN_TEMPLATE_FIELDS.map((f) => `"run.${f}"`).join(", ")}`,
              });
            }
            continue;
          }

          if (prefix === "env") {
            if (parts.length < 2) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Incomplete env expression "{{${expr}}}" - expected "env.<VAR_NAME>"`,
              });
              continue;
            }
            const varName = parts.slice(1).join(".");
            if (!getEnvAllowlist().has(varName)) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Environment variable "${varName}" is not in the workflow allowlist`,
              });
            }
            continue;
          }

          if (prefix === "secret") {
            if (parts.length !== 2 || !parts[1]) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Invalid secret expression "{{${expr}}}" - expected "secret.<KEY>"`,
              });
              continue;
            }

            if (secretStore && workflowName) {
              const secretKey = parts[1];
              const result = await secretStore.resolve(secretKey, workflowConsumer(workflowName));
              if (!result.granted) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Secret "${secretKey}" access denied for workflow "${workflowName}": ${result.reason ?? "unknown"}`,
                });
              } else if (result.value === null) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Secret "${secretKey}" not found in vault`,
                });
              }
            }
            continue;
          }

          if (prefix === "var") {
            if (parts.length !== 2 || !parts[1]) {
              warnings.push({
                stepSlug: slug,
                field: fieldName,
                message: `Invalid variable expression "{{${expr}}}" - expected "var.<KEY>"`,
              });
              continue;
            }

            if (variableStore) {
              const variableKey = parts[1];
              if (!variableStore.has(variableKey)) {
                warnings.push({
                  stepSlug: slug,
                  field: fieldName,
                  message: `Variable "${variableKey}" not found`,
                });
              }
            }
          }
        }
      }
    }
  }

  // An expression referencing the same invalid path several times (e.g.
  // `a + a`) reports it once per field.
  const seen = new Set<string>();
  return warnings.filter((w) => {
    const id = `${w.stepSlug}\0${w.field}\0${w.message}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
