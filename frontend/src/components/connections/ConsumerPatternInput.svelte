<!--
  @component
  Input of the consumer patterns that may use a connection or global secret:
  chips with suggestions (wildcards, the agent, existing workflows and
  extensions), free entry stays possible. Warns about patterns with an invalid
  format and exact patterns that name no existing workflow or extension, such
  as a misspelled `workflow:daly-report`.
-->
<script lang="ts">
import MultiSelect from "$lib/components/MultiSelect.svelte";
import { consumerPatternDescriptionKey, NO_KNOWN_CONSUMERS } from "$lib/connections/consumerPatterns";
import { loadKnownConsumers } from "$lib/connections/knownConsumers";
import { t } from "$lib/i18n.svelte";
import {
  type ConsumerTarget,
  consumerPatternSuggestions,
  isValidConsumerPattern,
  type KnownConsumers,
  unmatchedConsumerPatterns,
} from "$shared/consumers";

interface Props {
  /** ID of the text input, for the field's label. */
  id?: string;
  /** What the patterns grant access to; decides which suggestions fit. */
  target: ConsumerTarget;
  /** The patterns (bindable). */
  patterns: string[];
  /** Placeholder of the empty input. */
  placeholder?: string;
}

let { id, target, patterns = $bindable(), placeholder }: Props = $props();

let known = $state<KnownConsumers>(NO_KNOWN_CONSUMERS);
/** Whether workflows and extensions both loaded: only then are unmatched patterns reported. */
let complete = $state(false);

$effect(() => {
  let active = true;
  loadKnownConsumers().then((result) => {
    if (!active) return;
    known = result.known;
    complete = result.complete;
  });
  return () => {
    active = false;
  };
});

let suggestions = $derived(consumerPatternSuggestions(target, known));
let invalid = $derived(patterns.filter((pattern) => !isValidConsumerPattern(pattern)));
let unmatched = $derived(complete ? unmatchedConsumerPatterns(target, patterns, known) : []);

/**
 * The dropdown's explanation of a suggestion.
 *
 * @param pattern - A suggested pattern
 * @returns The translated description, or undefined for none
 */
function describe(pattern: string): string | undefined {
  const key = consumerPatternDescriptionKey(pattern);
  return key ? t(key) : undefined;
}
</script>

<div class="space-y-1">
  <MultiSelect
    {id}
    items={suggestions}
    bind:selected={patterns}
    allowCustom
    descriptionFor={describe}
    placeholder={patterns.length === 0 ? placeholder : ""}
  />
  {#if invalid.length > 0}
    <p class="text-xs text-destructive">
      {t("consumerPatterns.invalid", { patterns: invalid.join(", ") })}
    </p>
  {/if}
  {#if unmatched.length > 0}
    <p class="text-xs warning-text">{t("consumerPatterns.unmatched", { patterns: unmatched.join(", ") })}</p>
  {/if}
</div>
