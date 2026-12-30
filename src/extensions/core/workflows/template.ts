/**
 * Template resolution engine for workflow step fields.
 *
 * Resolves `{{trigger.payload}}`, `{{steps.<slug>.result}}`,
 * `{{env.<VAR>}}`, `{{secret.<KEY>}}`, and `{{var.<KEY>}}` expressions with
 * dot-path traversal. The `{{var.<KEY>}}` namespace substitutes a plaintext
 * global variable value with no decryption or ACL check.
 *
 * Environment variable access is restricted to an explicit allowlist to prevent
 * template injection attacks where attacker-controlled data (webhook payloads,
 * LLM outputs) can exfiltrate sensitive env vars through chained step results.
 */

import { isPlainPath, maskStringLiterals } from "@shared/templateExpression";
import { DEFAULT_ENV_ALLOWLIST, RUN_TEMPLATE_FIELDS, type RunTemplateInfo } from "@shared/workflows";
import type { TemplateVariableResolver } from "@src/variables";
import { quoteHyphenatedStepRefs } from "./stepRefs";
import { callsMethod, evaluateExpression, isForbiddenKey, referencesForbiddenKey } from "./templateEval";

/**
 * Minimal interface for secret resolution within templates.
 */
export interface TemplateSecretResolver {
  resolve(name: string, consumer: string): Promise<{ value: string | null; granted: boolean; reason?: string }>;
}

/**
 * The env allowlist prevents template injection attacks: if attacker-controlled
 * data (e.g. a webhook payload) is echoed by the LLM into a step result, and
 * a subsequent step uses `{{steps.<slug>.result}}`, the template engine would
 * resolve any `{{env.*}}` expressions found in that result. Without an
 * allowlist, this enables exfiltration of sensitive env vars like API keys.
 *
 * The default names come from the shared `DEFAULT_ENV_ALLOWLIST` so that this
 * resolver, the backend DAG validator, and the frontend template scope agree.
 * To add extra vars, set the `WORKFLOW_ENV_ALLOWLIST` environment variable to a
 * comma-separated list of additional var names.
 */

/** Lazily computed full allowlist (defaults + user-configured additions). */
let _envAllowlist: Set<string> | undefined;

/**
 * Returns the effective env var allowlist for workflow templates.
 * Merges the built-in defaults with any additional names specified in
 * `WORKFLOW_ENV_ALLOWLIST` (comma-separated).
 */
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

/** Context available during template resolution. */
export interface TemplateContext {
  /** The trigger payload (available to all steps). */
  triggerPayload?: unknown;
  /** Results from previously completed steps, keyed by slug. */
  stepResults: Record<string, unknown>;
  /** Step definitions (configs) from the workflow, keyed by slug. Available for cross-step config references. */
  stepConfigs?: Record<string, unknown>;
  /** The consumer identity secrets are resolved as (see `runConsumer.ts`). */
  secretConsumer?: string;
  /** The current run, exposed as `{{run.id}}`, `{{run.workflow}}`, `{{run.createdBy}}`, `{{run.baseUrl}}`, `{{run.url}}`. */
  run?: RunTemplateInfo;
  /** The secret resolver instance (optional - secret templates ignored if not provided). */
  secretStore?: TemplateSecretResolver;
  /** Variable resolver (optional - {{var.KEY}} left literal if absent). */
  variableStore?: TemplateVariableResolver;
  /** Iteration context (when inside an iterator body). */
  iterationContext?: {
    /** The current array element. */
    item: unknown;
    /** Zero-based iteration index. */
    itemIndex: number;
    /** The variable name for the current element (e.g. "item"). */
    as: string;
  };
}

/**
 * Traverse an object by dot-separated path segments.
 *
 * @param obj - The root object to traverse
 * @param segments - Path segments (e.g. ["result", "valid"])
 * @returns The resolved value, or undefined if the path is invalid
 */
function traversePath(obj: unknown, segments: string[]): unknown {
  let current = obj;
  for (const segment of segments) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    // Refuse prototype-chain / constructor escape keys, matching the evaluator's
    // sandbox. An access to such a key resolves to undefined (which surfaces as
    // the standard "unresolvable path" warning + literal fallback).
    if (isForbiddenKey(segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Stringify a resolved value for template substitution.
 *
 * @param value - The value to stringify
 * @returns String representation suitable for prompt injection
 */
function stringify(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** What `resolveTemplates` returns. */
export interface TemplateResolution {
  /** The text, with unresolvable expressions left as they are. */
  resolved: string;
  /** Problems a step may fail on: agent steps fail on any of them. */
  warnings: string[];
  /**
   * Hints for the job log only, such as a missing field of the loop variable.
   * Loop items may leave out optional fields, so no caller may fail on these.
   */
  notices: string[];
  /** The list itself, when the template is a single expression that yields one. */
  list?: readonly unknown[];
}

/** What one `{{...}}` expression yields. */
type ExpressionOutcome =
  | {
      ok: true;
      /** The value; it is inserted as text (lists and objects as JSON, null and undefined as nothing). */
      value: unknown;
      warning?: string;
      notice?: string;
    }
  /** Not resolvable: the expression stays in the text. */
  | { ok: false; warning: string };

/** Marks an expression as not resolvable. */
function unresolved(warning: string): ExpressionOutcome {
  return { ok: false, warning };
}

/**
 * Resolve all `{{...}}` template expressions in a string.
 *
 * Supported patterns:
 * - `{{trigger.payload}}` - full trigger payload
 * - `{{trigger.payload.field}}` - dot-path into trigger payload
 * - `{{steps.<slug>.result}}` - full result of a completed step
 * - `{{steps.<slug>.result.field}}` - dot-path into step result
 * - `{{steps.<slug>.config}}` - full config of any step in the workflow
 * - `{{steps.<slug>.config.field}}` - dot-path into step config
 * - `{{env.<VAR>}}` - environment variable
 * - `{{secret.<KEY>}}` - encrypted secret (decrypted at access, ACL-checked)
 * - `{{var.<KEY>}}` - plaintext global variable (no ACL, no decryption)
 * - `{{run.id}}` / `{{run.workflow}}` / `{{run.createdBy}}` / `{{run.baseUrl}}` / `{{run.url}}` - the current run
 * - `{{<alias>}}` / `{{<alias>.<path>}}` / `{{itemIndex}}` - the current element, inside an iterator body
 *
 * @param template - The template string with `{{...}}` expressions
 * @param ctx - The resolution context (trigger payload + step results + step configs)
 * @returns The resolved string with its warnings and notices
 */
export async function resolveTemplates(template: string, ctx: TemplateContext): Promise<TemplateResolution> {
  const warnings: string[] = [];
  const notices: string[] = [];
  const pattern = /\{\{([^}]+)\}\}/g;
  let resolved = "";
  let lastIndex = 0;
  let lastValue: unknown;

  for (let match = pattern.exec(template); match !== null; match = pattern.exec(template)) {
    resolved += template.slice(lastIndex, match.index);
    lastIndex = match.index + match[0].length;

    const expr = match[1]!.trim();
    const outcome = await resolveExpression(expr, ctx);
    if (outcome.warning) warnings.push(outcome.warning);
    if (!outcome.ok) {
      resolved += `{{${expr}}}`;
      continue;
    }
    if (outcome.notice) notices.push(outcome.notice);
    resolved += stringify(outcome.value);
    lastValue = outcome.value;
  }

  resolved += template.slice(lastIndex);
  const single = /^\s*\{\{[^}]+\}\}\s*$/.test(template);
  return { resolved, warnings, notices, ...(single && Array.isArray(lastValue) ? { list: lastValue } : {}) };
}

/** Resolves one expression (trimmed, without braces). */
async function resolveExpression(expr: string, ctx: TemplateContext): Promise<ExpressionOutcome> {
  // Sandbox guard (applies to ALL expressions, path and evaluated alike):
  // refuse any reference to a prototype-chain / constructor escape key.
  if (referencesForbiddenKey(expr)) return unresolved(`Forbidden key reference in template expression: ${expr}`);

  // Operators, function calls and literals go to the safe evaluator; only
  // plain dot-paths are looked up in the namespaces below.
  if (!isPlainPath(expr)) return evaluateTemplateExpression(expr, ctx);

  const parts = expr.split(".");
  // The loop variable comes first: its alias may be named like a namespace.
  if (ctx.iterationContext) {
    if (expr === "itemIndex") return { ok: true, value: ctx.iterationContext.itemIndex };
    if (parts[0] === ctx.iterationContext.as) return resolveLoopVariable(expr, parts, ctx.iterationContext.item);
  }

  switch (parts[0]) {
    case "env":
      if (parts.length >= 2) return resolveEnv(parts.slice(1).join("."));
      break;
    case "secret":
      if (parts.length === 2) return resolveSecret(expr, parts[1]!, ctx);
      break;
    case "var":
      if (parts.length === 2) return resolveVariable(expr, parts[1]!, ctx);
      break;
    case "run":
      if (parts.length === 2 && ctx.run && (RUN_TEMPLATE_FIELDS as readonly string[]).includes(parts[1]!)) {
        return { ok: true, value: ctx.run[parts[1] as keyof RunTemplateInfo] };
      }
      break;
    case "trigger":
      if (parts[1] === "payload") return resolvePath(expr, ctx.triggerPayload, parts.slice(2));
      break;
    case "steps":
      if (parts.length >= 3) return resolveStepReference(expr, parts, ctx);
      break;
  }
  return unrecognized(expr);
}

/** The outcome for a reference that fits no namespace. */
function unrecognized(expr: string): ExpressionOutcome {
  return unresolved(`Unrecognized template expression: ${expr}`);
}

/** Resolves a path into a value; without a path, the whole value (which may be missing). */
function resolvePath(expr: string, root: unknown, path: string[]): ExpressionOutcome {
  if (path.length === 0) return { ok: true, value: root };
  const value = traversePath(root, path);
  return value === undefined ? unresolved(`Unresolvable template path: ${expr}`) : { ok: true, value };
}

/**
 * Resolves `{{<alias>}}` or `{{<alias>.<path>}}`. Unlike other paths, a missing
 * field yields nothing and only a notice: workflows rely on that for optional
 * fields of loop items, and a warning would fail their agent steps.
 */
function resolveLoopVariable(expr: string, parts: string[], item: unknown): ExpressionOutcome {
  const value = traversePath(item, parts.slice(1));
  if (value !== undefined || parts.length === 1) return { ok: true, value };
  return {
    ok: true,
    value,
    notice: `The current element has no "${parts.slice(1).join(".")}", used as empty: ${expr}`,
  };
}

/** Resolves `{{env.<VAR>}}`, restricted to the allowlist to prevent template injection. */
function resolveEnv(varName: string): ExpressionOutcome {
  if (!getEnvAllowlist().has(varName)) {
    return unresolved(`Access denied for env var "${varName}" - not in workflow allowlist`);
  }
  const value = process.env[varName];
  return { ok: true, value, ...(value === undefined ? { warning: `Env var "${varName}" is not set` } : {}) };
}

/** Resolves `{{secret.<KEY>}}` through the secret store with the run's identity. */
async function resolveSecret(expr: string, name: string, ctx: TemplateContext): Promise<ExpressionOutcome> {
  if (!ctx.secretStore) return unresolved(`Secret store not available for template: ${expr}`);
  if (!ctx.secretConsumer) return unresolved(`No identity set for secret resolution: ${expr}`);
  const { granted, value, reason } = await ctx.secretStore.resolve(name, ctx.secretConsumer);
  if (!granted) {
    return unresolved(`Access denied for secret "${name}" as "${ctx.secretConsumer}": ${reason ?? "no reason"}`);
  }
  return value === null ? unresolved(`Secret "${name}" not found`) : { ok: true, value };
}

/** Resolves `{{var.<KEY>}}`, a plaintext global variable (no decryption, no ACL). */
function resolveVariable(expr: string, key: string, ctx: TemplateContext): ExpressionOutcome {
  if (!ctx.variableStore) return unresolved(`Variable store not available for template: ${expr}`);
  const value = ctx.variableStore.resolve(key);
  return value === null ? unresolved(`Variable "${key}" not found`) : { ok: true, value };
}

/** Resolves `{{steps.<slug>.result[.<path>]}}` and `{{steps.<slug>.config[.<path>]}}`. */
function resolveStepReference(expr: string, parts: string[], ctx: TemplateContext): ExpressionOutcome {
  const [, slug, accessor, ...path] = parts as [string, string, string, ...string[]];
  if (accessor === "config") {
    if (!ctx.stepConfigs || !(slug in ctx.stepConfigs)) {
      return unresolved(`Unknown step slug in config template: ${slug}`);
    }
    return resolvePath(expr, ctx.stepConfigs[slug], path);
  }
  if (!slug || !(slug in ctx.stepResults)) return unresolved(`Unknown step slug in template: ${slug}`);
  return accessor === "result" ? resolvePath(expr, ctx.stepResults[slug], path) : unrecognized(expr);
}

/** Matches a `secret.` / `env.` namespace reference outside a member chain. */
const GUARDED_NAMESPACE_REF = /(?<![A-Za-z0-9_$.])(secret|env)\s*\./;

/**
 * Evaluates an expression body (operators, function calls, literals) with the
 * safe evaluator.
 *
 * The evaluator runs against a NON-SENSITIVE scope only. Guarded namespaces
 * (secret, env) are never placed in the scope; an expression using them is
 * rejected with a dedicated warning. A non-finite numeric result (`NaN`, e.g.
 * arithmetic on a missing value, or `Infinity`) is substituted as is, with a
 * warning.
 *
 * @param trimmed - The trimmed expression body (without braces)
 * @param ctx - The template resolution context
 * @returns The value (plus a warning for a non-finite number), or a warning when the expression is left literal
 */
function evaluateTemplateExpression(trimmed: string, ctx: TemplateContext): ExpressionOutcome {
  const guarded = GUARDED_NAMESPACE_REF.exec(maskStringLiterals(trimmed));
  if (guarded) {
    return {
      ok: false,
      warning: `"${guarded[1]}" cannot be used inside an expression, only as a plain {{${guarded[1]}.<NAME>}} reference: ${trimmed}`,
    };
  }
  const knownSlugs = Object.keys({ ...ctx.stepResults, ...ctx.stepConfigs });
  const expr = quoteHyphenatedStepRefs(trimmed, knownSlugs);
  let data = ctx;
  if (callsMethod(expr)) {
    try {
      data = copyTemplateData(ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, warning: `Failed to copy the data for template expression "${trimmed}": ${message}` };
    }
  }
  const result = evaluateExpression(expr, buildExpressionScopeNamespaces(data));
  if (!result.ok) {
    return { ok: false, warning: result.warning ?? `Unrecognized template expression: ${trimmed}` };
  }
  if (typeof result.value === "number" && !Number.isFinite(result.value)) {
    return {
      ok: true,
      // As text: JSON has no NaN or Infinity.
      value: String(result.value),
      warning: `Template expression evaluated to ${result.value} (missing value or non-numeric operand?): ${trimmed}`,
    };
  }
  return { ok: true, value: result.value };
}

/**
 * Copies the data an expression can reach, so a method that works in place
 * (`list.sort()`, `list.push(1)`) does not change step results or the trigger
 * payload for later templates. Variables are text and need no copy.
 *
 * @param ctx - The template resolution context
 * @returns The context with its data copied
 * @throws {DataCloneError} When a value cannot be copied, e.g. a function
 */
function copyTemplateData(ctx: TemplateContext): TemplateContext {
  const { triggerPayload, stepResults, stepConfigs, iterationContext } = ctx;
  return { ...ctx, ...structuredClone({ triggerPayload, stepResults, stepConfigs, iterationContext }) };
}

/**
 * Builds the non-sensitive namespace values exposed to the expression
 * evaluator. Includes `trigger`, `run`, `steps` (result + config), `var`, and - when
 * inside an iterator body - the iterator alias and `itemIndex`.
 *
 * Deliberately EXCLUDES `secret` and `env`: those are access-controlled and are
 * resolved by dedicated branches before evaluation, never exposed to arbitrary
 * expression logic.
 *
 * @param ctx - The template resolution context
 * @returns A record of namespace name to value for the evaluation scope
 */
function buildExpressionScopeNamespaces(ctx: TemplateContext): Record<string, unknown> {
  const ns: Record<string, unknown> = {};

  // trigger.payload -> expose as `trigger: { payload }`
  ns.trigger = { payload: ctx.triggerPayload };

  // run.<field> -> the current workflow run
  if (ctx.run) ns.run = { ...ctx.run };

  // steps.<slug>.result / .config -> expose as `steps: { <slug>: { result, config } }`
  const steps: Record<string, { result?: unknown; config?: unknown }> = {};
  for (const [slug, result] of Object.entries(ctx.stepResults)) {
    steps[slug] = { result };
  }
  if (ctx.stepConfigs) {
    for (const [slug, config] of Object.entries(ctx.stepConfigs)) {
      steps[slug] = { ...(steps[slug] ?? {}), config };
    }
  }
  ns.steps = steps;

  // var.<KEY> - plaintext global variables (no ACL). The variable keys are not
  // enumerable up front, so `var` is exposed as a lazy lookup backed by the
  // resolver. The proxy target is null-prototype so that stray prototype-chain
  // keys (constructor, etc.) are not reachable even before the lexical
  // forbidden-key check.
  if (ctx.variableStore) {
    const store = ctx.variableStore;
    ns.var = new Proxy(Object.create(null), {
      get(_t, key: string) {
        return store.has(key) ? store.resolve(key) : undefined;
      },
      has(_t, key: string) {
        return store.has(key);
      },
    });
  }

  // Iterator body: alias + itemIndex
  if (ctx.iterationContext) {
    ns[ctx.iterationContext.as] = ctx.iterationContext.item;
    ns.itemIndex = ctx.iterationContext.itemIndex;
  }

  return ns;
}
