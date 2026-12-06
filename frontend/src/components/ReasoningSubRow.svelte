<script lang="ts">
import ArrowElbowDownRightIcon from "phosphor-svelte/lib/ArrowElbowDownRightIcon";
import { t } from "$lib/i18n.svelte";
import type { ReasoningIntent } from "../../../shared/models";
import ReasoningLevelSelect from "./ReasoningLevelSelect.svelte";

interface Props {
  /** The intent whose reasoning level this row controls. */
  intent: ReasoningIntent;
  /** Label of the block this row belongs to (names it for screen readers). */
  label: string;
  /** Whether the select is disabled. */
  disabled?: boolean;
}

let { intent, label, disabled = false }: Props = $props();
</script>

<!-- Indented sub-option of the model block above it. -->
<div class="flex items-center justify-between border-t border-border py-2 pr-3 pl-5">
  <div class="flex min-w-0 flex-1 items-start gap-2">
    <ArrowElbowDownRightIcon class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    <div class="min-w-0">
      <p class="text-sm font-medium">{t("models.reasoning")}</p>
      <p class="text-xs text-muted-foreground">{t("models.reasoningHint")}</p>
    </div>
  </div>
  <ReasoningLevelSelect {intent} {label} {disabled} />
</div>
