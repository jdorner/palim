<!-- Which files an upload accepts: common presets, or a custom list in the syntax of the HTML `accept` attribute. -->
<script lang="ts">
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";

interface Props {
  /** Id of the select element, for its label. */
  id: string;
  /** The accept list ("" = any file). */
  value: string;
  /** Called with the new list. */
  onchange: (value: string) => void;
  /** Extra classes of the controls. */
  class?: string;
}

let { id, value, onchange, class: className = "" }: Props = $props();

const PRESETS = [
  { value: "image/*", labelKey: "fieldBuilder.acceptImages" },
  { value: "image/*,application/pdf", labelKey: "fieldBuilder.acceptImagesPdf" },
  { value: "", labelKey: "fieldBuilder.acceptAny" },
] as const;
const CUSTOM = "__custom__";

/** Whether the custom input is shown (set when picked, or when the value matches no preset). */
let custom = $state(false);
const choice = $derived(custom || !PRESETS.some((p) => p.value === value) ? CUSTOM : value);
</script>

<div class="flex min-w-0 flex-col gap-1">
  <NativeSelect
    {id}
    class={className}
    value={choice}
    onchange={(e) => {
      const next = e.currentTarget.value;
      custom = next === CUSTOM;
      if (!custom) onchange(next);
    }}
    size="sm"
  >
    {#each PRESETS as preset (preset.value)}
      <option value={preset.value}>{t(preset.labelKey)}</option>
    {/each}
    <option value={CUSTOM}>{t("fieldBuilder.acceptCustom")}</option>
  </NativeSelect>
  {#if choice === CUSTOM}
    <Input
      aria-label={t("fieldBuilder.acceptList")}
      class="font-mono {className}"
      placeholder="image/*,.csv"
      {value}
      oninput={(e) => onchange(e.currentTarget.value)}
      size="sm"
    />
  {/if}
</div>
