/**
 * Consumer pattern inputs (connections, global secrets): describing patterns
 * in the suggestion dropdown. Loading the existing consumers is in
 * `knownConsumers.ts`.
 *
 * Which patterns are suggested and which count as pointing at nothing is
 * decided in `shared/consumers.ts`; this module only adds the frontend side.
 *
 * @module
 */

import { type KnownConsumers, staticConsumerPatterns } from "$shared/consumers";
import type { CoreKey } from "../i18nCore";

/** No consumers known (yet): suggestions fall back to the static patterns. */
export const NO_KNOWN_CONSUMERS: KnownConsumers = { workflows: [], extensions: [] };

/** Description keys of the patterns with a fixed meaning. */
const STATIC_DESCRIPTIONS: Record<string, CoreKey> = {
  "*": "consumerPatterns.describe.any",
  "workflow:*": "consumerPatterns.describe.allWorkflows",
  "agent:*": "consumerPatterns.describe.allAgent",
  "agent:sandbox": "consumerPatterns.describe.agentSandbox",
  "ext:*": "consumerPatterns.describe.allExtensions",
};

/**
 * The description key of a pattern for the suggestion dropdown.
 *
 * @param pattern - A consumer pattern
 * @returns The key, or undefined when the pattern has no description
 */
export function consumerPatternDescriptionKey(pattern: string): CoreKey | undefined {
  const fixed = STATIC_DESCRIPTIONS[pattern];
  if (fixed) return fixed;
  if (pattern.startsWith("workflow:")) return "consumerPatterns.describe.workflow";
  if (pattern.startsWith("ext:")) return "consumerPatterns.describe.extension";
  return undefined;
}

/**
 * The static patterns without a description key (for the test that keeps the
 * map above in step with `shared/consumers.ts`).
 *
 * @returns The patterns missing from the description map
 */
export function undescribedStaticPatterns(): string[] {
  return staticConsumerPatterns().filter((pattern) => !(pattern in STATIC_DESCRIPTIONS));
}
