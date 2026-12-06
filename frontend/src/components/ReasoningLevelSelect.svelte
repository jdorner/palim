<script lang="ts">
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import { modelStore } from "$lib/modelStore.svelte";
import { toast } from "$lib/toast.svelte";
import { REASONING_LEVELS, type ReasoningIntent, type ReasoningLevel } from "../../../shared/models";

interface Props {
  /** The intent whose reasoning level this select controls. */
  intent: ReasoningIntent;
  /** Accessible label naming what the level applies to. */
  label: string;
  /** Whether the select is disabled. */
  disabled?: boolean;
}

let { intent, label, disabled = false }: Props = $props();

let saving = $state(false);

/** Saves the chosen level; the store keeps the previous one if saving fails. */
async function onLevelChange(event: Event) {
  const select = event.target as HTMLSelectElement;
  const level = select.value as ReasoningLevel;
  if (level === modelStore.reasoningLevels[intent]) return;
  saving = true;
  const ok = await modelStore.setReasoningLevel(intent, level);
  saving = false;
  if (ok) {
    toast.success(t("models.saved"));
  } else {
    // Put the select back on the stored level.
    select.value = modelStore.reasoningLevels[intent];
    toast.error(t("models.saveFailed"));
  }
}
</script>

<NativeSelect
  name="reasoning-{intent}"
  class="ml-3 h-8 w-auto max-w-50 px-2 py-0"
  value={modelStore.reasoningLevels[intent]}
  onchange={onLevelChange}
  disabled={disabled || saving || !modelStore.loaded}
  aria-label={t("models.selectReasoning", { label })}
>
  {#each REASONING_LEVELS as level (level)}
    <option value={level}>{t(`models.reasoningLevel.${level}`)}</option>
  {/each}
</NativeSelect>
