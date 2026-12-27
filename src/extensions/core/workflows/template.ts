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
  /** The workflow name (used as consumer identity for secret resolution). */
  workflowName?: string;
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
 *
 * @param template - The template string with `{{...}}` expressions
 * @param ctx - The resolution context (trigger payload + step results + step configs)
 * @returns The resolved string, with unresolvable expressions left as-is, and
 *   the list itself when the template is a single expression that yields one
 */
export async function resolveTemplates(
  template: string,
  ctx: TemplateContext,
): Promise<{ resolved: string; warnings: string[]; list?: readonly unknown[] }> {
  const warnings: string[] = [];
  const pattern = /\{\{([^}]+)\}\}/g;
  let resolved = "";
  let lastIndex = 0;
  let lastValue: unknown;
  /** Keeps the value for `list` and returns its text. */
  const put = (value: unknown): string => {
    lastValue = value;
    return stringify(value);
  };

  for (let match = pattern.exec(template); match !== null; match = pattern.exec(template)) {
    resolved += template.slice(lastIndex, match.index);
    lastIndex = match.index + match[0].length;

    const expr: string = match[1]!;
    const trimmed = expr.trim();
    const parts = trimmed.split(".");

    // Sandbox guard (applies to ALL expressions, path and evaluated alike):
    // refuse any reference to a prototype-chain / constructor escape key. Such
    // an expression is left literal with a warning and never resolved.
    if (referencesForbiddenKey(trimmed)) {
      warnings.push(`Forbidden key reference in template expression: ${trimmed}`);
      resolved += `{{${trimmed}}}`;
      continue;
    }

    // Anything that is not a plain dot-path (operators, function calls,
    // literals) goes to the safe evaluator; only plain paths take the
    // namespace branches below.
    if (!isPlainPath(trimmed)) {
      const evaluated = evaluateTemplateExpression(trimmed, ctx);
      if (evaluated.ok) {
        if (evaluated.warning) warnings.push(evaluated.warning);
        resolved += evaluated.text;
        lastValue = evaluated.value;
      } else {
        warnings.push(evaluated.warning);
        resolved += `{{${trimmed}}}`;
      }
      continue;
    }

    // {{itemIndex}} - zero-based iteration index (only inside iterator body)
    if (trimmed === "itemIndex" && ctx.iterationContext) {
      resolved += String(ctx.iterationContext.itemIndex);
      continue;
    }

    // {{<as>}} or {{<as>.<path>}} - current iteration item (only inside iterator body)
    if (ctx.iterationContext && parts[0] === ctx.iterationContext.as) {
      if (parts.length === 1) {
        resolved += put(ctx.iterationContext.item);
      } else {
        const value = traversePath(ctx.iterationContext.item, parts.slice(1));
        resolved += put(value);
      }
      continue;
    }

    // {{env.<VAR>}} - restricted to allowlist to prevent template injection
    if (parts[0] === "env" && parts.length >= 2) {
      const varName = parts.slice(1).join(".");
      if (!getEnvAllowlist().has(varName)) {
        warnings.push(`Access denied for env var "${varName}" - not in workflow allowlist`);
        resolved += `{{${trimmed}}}`;
      } else {
        const value = process.env[varName];
        if (value === undefined) warnings.push(`Env var "${varName}" is not set`);
        resolved += value ?? "";
      }
      continue;
    }

    // {{secret.<KEY>}} - decrypt via secret store with workflow identity
    if (parts[0] === "secret" && parts.length === 2) {
      const secretName = parts[1]!;
      if (!ctx.secretStore) {
        warnings.push(`Secret store not available for template: ${trimmed}`);
        resolved += `{{${trimmed}}}`;
        continue;
      }
      if (!ctx.workflowName) {
        warnings.push(`Workflow name not set for secret resolution: ${trimmed}`);
        resolved += `{{${trimmed}}}`;
        continue;
      }
      const result = await ctx.secretStore.resolve(secretName, `workflow:${ctx.workflowName}`);
      if (!result.granted) {
        warnings.push(`Access denied for secret "${secretName}": ${result.reason ?? "no reason"}`);
        resolved += `{{${trimmed}}}`;
      } else if (result.value === null) {
        warnings.push(`Secret "${secretName}" not found`);
        resolved += `{{${trimmed}}}`;
      } else {
        resolved += result.value;
      }
      continue;
    }

    // {{var.<KEY>}} - plaintext global variable (no decryption, no ACL)
    if (parts[0] === "var" && parts.length === 2) {
      const key = parts[1]!;
      if (!ctx.variableStore) {
        warnings.push(`Variable store not available for template: ${trimmed}`);
        resolved += `{{${trimmed}}}`;
        continue;
      }
      const value = ctx.variableStore.resolve(key);
      if (value === null) {
        warnings.push(`Variable "${key}" not found`);
        resolved += `{{${trimmed}}}`;
        continue;
      }
      resolved += value;
      continue;
    }

    // {{run.<field>}} - the current workflow run (id, workflow, createdBy, baseUrl, url)
    if (parts[0] === "run" && parts.length === 2 && ctx.run) {
      const field = parts[1]!;
      if ((RUN_TEMPLATE_FIELDS as readonly string[]).includes(field)) {
        resolved += ctx.run[field as keyof RunTemplateInfo] ?? "";
        continue;
      }
    }

    // {{trigger.payload}} or {{trigger.payload.field.subfield}}
    if (parts[0] === "trigger" && parts[1] === "payload") {
      if (parts.length === 2) {
        resolved += put(ctx.triggerPayload);
      } else {
        const value = traversePath(ctx.triggerPayload, parts.slice(2));
        if (typeof value === "undefined") {
          warnings.push(`Unresolvable template path: ${trimmed}`);
          resolved += `{{${trimmed}}}`;
        } else {
          resolved += put(value);
        }
      }
      continue;
    }

    // {{steps.<slug>.result}} or {{steps.<slug>.result.field}}
    // {{steps.<slug>.config}} or {{steps.<slug>.config.field}}
    if (parts[0] === "steps" && parts.length >= 3) {
      const slug = parts[1];

      // {{steps.<slug>.config}} or {{steps.<slug>.config.<path>}}
      if (parts[2] === "config") {
        if (!ctx.stepConfigs || !(slug! in ctx.stepConfigs)) {
          warnings.push(`Unknown step slug in config template: ${slug}`);
          resolved += `{{${trimmed}}}`;
          continue;
        }
        const stepConfig = ctx.stepConfigs[slug!];
        if (parts.length === 3) {
          resolved += put(stepConfig);
        } else {
          const value = traversePath(stepConfig, parts.slice(3));
          if (value === undefined) {
            warnings.push(`Unresolvable template path: ${trimmed}`);
            resolved += `{{${trimmed}}}`;
          } else {
            resolved += put(value);
          }
        }
        continue;
      }

      // {{steps.<slug>.result}} or {{steps.<slug>.result.<path>}}
      if (!slug || !(slug in ctx.stepResults)) {
        warnings.push(`Unknown step slug in template: ${slug}`);
        resolved += `{{${trimmed}}}`;
        continue;
      }
      const stepResult = ctx.stepResults[slug];
      if (parts[2] === "result") {
        if (parts.length === 3) {
          resolved += put(stepResult);
        } else {
          const value = traversePath(stepResult, parts.slice(3));
          if (value === undefined) {
            warnings.push(`Unresolvable template path: ${trimmed}`);
            resolved += `{{${trimmed}}}`;
          } else {
            resolved += put(value);
          }
        }
        continue;
      }
    }

    warnings.push(`Unrecognized template expression: ${trimmed}`);
    resolved += `{{${trimmed}}}`;
  }

  resolved += template.slice(lastIndex);
  const single = /^\s*\{\{[^}]+\}\}\s*$/.test(template);
  return { resolved, warnings, ...(single && Array.isArray(lastValue) ? { list: lastValue } : {}) };
}

/** Matches a `secret.` / `env.` namespace reference outside a member chain. */
const GUARDED_NAMESPACE_REF = /(?<![A-Za-z0-9_$.])(secret|env)\s*\./;

/**
 * Evaluates an expression body (operators, function calls, literals) with the
 * safe evaluator and stringifies the result.
 *
 * The evaluator runs against a NON-SENSITIVE scope only. Guarded namespaces
 * (secret, env) are never placed in the scope; an expression using them is
 * rejected with a dedicated warning. A non-finite numeric result (`NaN`, e.g.
 * arithmetic on a missing value, or `Infinity`) is substituted as is, with a
 * warning.
 *
 * @param trimmed - The trimmed expression body (without braces)
 * @param ctx - The template resolution context
 * @returns The substitution text (plus a warning for a non-finite number), or a warning when the expression is left literal
 */
function evaluateTemplateExpression(
  trimmed: string,
  ctx: TemplateContext,
): { ok: true; text: string; value: unknown; warning?: string } | { ok: false; warning: string } {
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
      text: String(result.value),
      value: result.value,
      warning: `Template expression evaluated to ${result.value} (missing value or non-numeric operand?): ${trimmed}`,
    };
  }
  return { ok: true, text: stringify(result.value), value: result.value };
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
