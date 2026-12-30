/**
 * Consumer patterns of the secret vault ACL (also used for connections).
 *
 * Provides wildcard-based consumer identity matching used by the
 * SecretVault's per-row ACL checks.
 *
 * @module
 */

import { AGENT_CONNECTION_CONSUMER } from "./connections";

/**
 * Check whether a consumer identity matches an allowed pattern.
 *
 * Supports:
 * - Exact match: `"ext:telegram"` matches `"ext:telegram"`
 * - Wildcard suffix: `"workflow:*"` matches `"workflow:anything"`
 * - Global wildcard: `"*"` matches everything
 *
 * @param consumer - The consumer identity to check
 * @param pattern - The allowed pattern from the ACL
 * @returns True if the consumer matches the pattern
 */
export function matchesPattern(consumer: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (pattern === consumer) return true;

  // Wildcard suffix: "workflow:*" matches "workflow:anything"
  const prefix = pattern.slice(0, -1); // "workflow:"
  if (pattern.endsWith(":*") && consumer.length > prefix.length) {
    return consumer.startsWith(prefix);
  }

  return false;
}

/**
 * The consumer identity of a workflow: what its runs may use is granted to it.
 *
 * @param name - The workflow name
 * @returns `workflow:<name>`
 */
export function workflowConsumer(name: string): string {
  return `workflow:${name}`;
}

/**
 * The consumer identity of a workflow's test runs, which execute a definition
 * nobody approved. Its own prefix keeps `workflow:<name>` and `workflow:*`
 * from covering it; access for test runs has to be granted explicitly.
 *
 * @param name - The workflow name
 * @returns `workflow-test:<name>`
 */
export function workflowTestConsumer(name: string): string {
  return `workflow-test:${name}`;
}

/** Valid consumer pattern: exact identity, wildcard suffix, or global wildcard. */
const CONSUMER_PATTERN_RE = /^(\*|[a-z][a-z0-9-]*:[a-z0-9_-]+|[a-z][a-z0-9-]*:\*)$/;

/**
 * Validates that a consumer pattern string matches one of the allowed formats:
 * - Global wildcard: `*`
 * - Exact identity: `prefix:name` (e.g. `ext:telegram`, `workflow:daily`)
 * - Wildcard suffix: `prefix:*` (e.g. `ext:*`, `workflow:*`)
 *
 * @param pattern - The consumer pattern to validate
 * @returns True if the pattern is valid
 */
export function isValidConsumerPattern(pattern: string): boolean {
  return CONSUMER_PATTERN_RE.test(pattern);
}

/**
 * The patterns of a proposal that an ACL does not grant yet: those no
 * existing pattern matches (`workflow:*` covers `workflow:daily`, `*` covers
 * everything). Invalid and duplicate patterns are dropped.
 *
 * @param existing - The ACL's current consumer patterns
 * @param proposed - The patterns that should be granted
 * @returns The proposed patterns not covered yet, in proposal order
 */
export function missingConsumerPatterns(existing: readonly string[], proposed: readonly string[]): string[] {
  const missing: string[] = [];
  for (const pattern of proposed) {
    if (!isValidConsumerPattern(pattern) || missing.includes(pattern)) continue;
    if (!existing.some((granted) => matchesPattern(pattern, granted))) missing.push(pattern);
  }
  return missing;
}

/**
 * What a consumer pattern list grants access to. Connections are used by
 * workflows, the agent and extensions; global secrets only by workflows and
 * extensions (the agent never reads them).
 */
export type ConsumerTarget = "connection" | "secret";

/** The consumers that exist right now, as names without prefix. */
export interface KnownConsumers {
  /** Workflow names (consumer `workflow:<name>`). */
  workflows: readonly string[];
  /** Installed extension names (consumer `ext:<name>`). */
  extensions: readonly string[];
}

/**
 * The patterns every list suggests, in display order, per target: the global
 * wildcard and the prefix wildcards. The agent's identity is fixed, so it is
 * listed here too. Each has a translated description under
 * `consumerPatterns.describe.<pattern>` in the frontend.
 */
const STATIC_PATTERNS: Record<ConsumerTarget, { workflows: string[]; agent: string[]; extensions: string[] }> = {
  connection: { workflows: ["workflow:*"], agent: ["agent:*", AGENT_CONNECTION_CONSUMER], extensions: ["ext:*"] },
  secret: { workflows: ["workflow:*"], agent: [], extensions: ["ext:*"] },
};

/**
 * The patterns with a fixed meaning that suggestion lists describe.
 *
 * @returns Every static pattern of every target, without duplicates
 */
export function staticConsumerPatterns(): string[] {
  const all = Object.values(STATIC_PATTERNS).flatMap((group) => [
    "*",
    ...group.workflows,
    ...group.agent,
    ...group.extensions,
  ]);
  return [...new Set(all)];
}

/**
 * Consumer identities of existing workflows and extensions that form valid
 * patterns, sorted by name.
 *
 * @param prefix - The identity prefix (`workflow` or `ext`)
 * @param names - The names without prefix
 * @returns The identities, e.g. `workflow:daily-report`
 */
function identities(prefix: string, names: readonly string[]): string[] {
  return [...new Set(names)]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => `${prefix}:${name}`)
    .filter(isValidConsumerPattern);
}

/**
 * Suggestions for a consumer pattern input: the global wildcard, then per
 * kind its wildcard followed by the existing identities (workflows, the agent,
 * extensions).
 *
 * @param target - What the patterns grant access to
 * @param known - The existing workflows and extensions
 * @returns The suggested patterns, in display order, without duplicates
 */
export function consumerPatternSuggestions(target: ConsumerTarget, known: KnownConsumers): string[] {
  const groups = STATIC_PATTERNS[target];
  return [
    ...new Set([
      "*",
      ...groups.workflows,
      ...identities("workflow", known.workflows),
      ...groups.agent,
      ...groups.extensions,
      ...identities("ext", known.extensions),
    ]),
  ];
}

/**
 * The exact patterns of a list that name no existing consumer, such as a
 * misspelled `workflow:daly-report`. Wildcards never count (they also grant
 * consumers added later), and neither do invalid patterns (the save rejects
 * those).
 *
 * @param target - What the patterns grant access to
 * @param patterns - The patterns to check
 * @param known - The existing workflows and extensions
 * @returns The patterns that point at nothing, in list order
 */
export function unmatchedConsumerPatterns(
  target: ConsumerTarget,
  patterns: readonly string[],
  known: KnownConsumers,
): string[] {
  const existing = new Set([
    ...identities("workflow", known.workflows),
    ...identities("workflow-test", known.workflows),
    ...STATIC_PATTERNS[target].agent,
    ...identities("ext", known.extensions),
  ]);
  return patterns.filter(
    (pattern) =>
      isValidConsumerPattern(pattern) && pattern !== "*" && !pattern.endsWith(":*") && !existing.has(pattern),
  );
}
