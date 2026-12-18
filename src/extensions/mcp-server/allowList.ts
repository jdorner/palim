/**
 * Workflow allow-list: decides which workflows the MCP endpoint exposes.
 *
 * Patterns use the consumer syntax of the secret ACLs, applied to the identity
 * `workflow:<name>`: `*` and `workflow:*` match every workflow, a pattern
 * ending in `*` matches by prefix (`workflow:manual-*`), anything else must
 * match exactly (`workflow:manual-motd-message`). An empty list exposes all
 * workflows.
 *
 * @module
 */

/** Identity prefix a workflow name is matched under. */
const WORKFLOW_PREFIX = "workflow:";

/**
 * Checks one identity against one pattern.
 *
 * @param identity - The identity, e.g. `workflow:daily-report`
 * @param pattern - The pattern, e.g. `workflow:*`
 * @returns True when the pattern matches
 */
export function matchesPattern(identity: string, pattern: string): boolean {
  if (pattern === "*" || pattern === identity) return true;
  if (pattern.endsWith("*")) return identity.startsWith(pattern.slice(0, -1));
  return false;
}

/**
 * Normalizes the configured patterns: trims entries, drops empty ones, and
 * accepts a comma-separated string (env var form).
 *
 * @param raw - The configured value
 * @returns The patterns, or an empty list (no restriction)
 */
export function normalizePatterns(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  return list.map((p) => String(p).trim()).filter((p) => p.length > 0);
}

/**
 * Lists the patterns offered in the settings dropdown: the match-all pattern
 * first, then one exact pattern per workflow, sorted by name.
 *
 * @param workflowNames - Names of the loaded workflows
 * @returns The pattern suggestions
 */
export function patternSuggestions(workflowNames: readonly string[]): string[] {
  const exact = [...new Set(workflowNames)].sort().map((name) => `${WORKFLOW_PREFIX}${name}`);
  return [`${WORKFLOW_PREFIX}*`, ...exact];
}

/**
 * Builds the allow check for a set of patterns.
 *
 * @param patterns - Normalized patterns; empty means every workflow is allowed
 * @returns A predicate over workflow names
 */
export function createAllowCheck(patterns: string[]): (workflowName: string) => boolean {
  if (patterns.length === 0) return () => true;
  return (name) => patterns.some((p) => matchesPattern(`${WORKFLOW_PREFIX}${name}`, p));
}

/**
 * Tells whether a set of patterns exposes every workflow, including ones whose
 * name is unknown.
 *
 * @param patterns - Normalized patterns
 * @returns True for an empty list or one containing `*` or `workflow:*`
 */
export function allowsAll(patterns: string[]): boolean {
  return patterns.length === 0 || patterns.some((p) => p === "*" || p === `${WORKFLOW_PREFIX}*`);
}
