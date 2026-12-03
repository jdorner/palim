/**
 * ACL pattern matching for secrets.
 *
 * Provides wildcard-based consumer identity matching used by the
 * SecretVault's per-row ACL checks.
 *
 * @module
 */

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
