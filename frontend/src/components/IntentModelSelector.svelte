<script lang="ts">
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import type { AvailableModel, ModelIntent, ReasoningIntent } from "../../../shared/models";
import ReasoningSubRow from "./ReasoningSubRow.svelte";

interface Props {
  /** The model intent this selector controls. */
  intent: ModelIntent;
  /** Human-readable label for the intent. */
  label: string;
  /** Description shown below the label. */
  description: string;
  /** Available models to choose from. */
  models: AvailableModel[];
  /** Currently assigned model ID for this intent (null = default). */
  selectedModelId: string | null;
  /** The default/fallback model ID shown when no override is set. */
  defaultModelId: string | null;
  /** Whether the selector is disabled. */
  disabled?: boolean;
  /** Callback when the user selects a model or clears the override. */
  onchange: (intent: ModelIntent, modelId: string | null) => void;
  /** When set, the block also offers this intent's reasoning level. */
  reasoningIntent?: ReasoningIntent;
}

let {
  intent,
  label,
  description,
  models,
  selectedModelId,
  defaultModelId,
  disabled = false,
  onchange,
  reasoningIntent,
}: Props = $props();

function handleChange(event: Event) {
  const target = event.target as HTMLSelectElement;
  const value = target.value;
  if (value === "") {
    onchange(intent, null);
  } else {
    onchange(intent, value);
  }
}
</script>

<div class="rounded-md border border-border">
  <div class="flex items-center justify-between px-3 py-2">
    <div class="min-w-0 flex-1">
      <p class="text-sm font-medium">{label}</p>
      <p class="text-xs text-muted-foreground">{description}</p>
    </div>
    <NativeSelect
      name="intent-{intent}"
      class="ml-3 h-8 w-auto max-w-50 px-2 py-0"
      value={selectedModelId ?? ""}
      onchange={handleChange}
      {disabled}
      aria-label={t("models.selectForIntent", { label })}
    >
      <option value="">
        {defaultModelId ? t("models.defaultWith", { model: defaultModelId }) : t("models.default")}
      </option>
      {#each models as model (model.id)}
        <option value={model.id}>{model.id}</option>
      {/each}
    </NativeSelect>
  </div>
  {#if reasoningIntent}
    <ReasoningSubRow intent={reasoningIntent} {label} {disabled} />
  {/if}
</div>
