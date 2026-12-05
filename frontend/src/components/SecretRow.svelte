<script lang="ts">
import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
import CircleIcon from "phosphor-svelte/lib/CircleIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import type { Snippet } from "svelte";
import { Button } from "$lib/components/ui/button";
import { t } from "$lib/i18n.svelte";

/**
 * One secret in a secrets list: a status icon, the key, optional badges and
 * edit/delete actions, with row-specific content rendered beneath.
 */
interface Props {
  /** Secret key. */
  secretKey: string;
  /** Whether a value is stored for the key. */
  isSet: boolean;
  /** Highlight the row (e.g. while it is being edited elsewhere). */
  highlighted?: boolean;
  /** Edit action; the button is hidden when omitted. */
  onEdit?: () => void;
  /** Delete action; the button is hidden when omitted. */
  onDelete?: () => void;
  /** Badges and indicators rendered after the key. */
  badges?: Snippet;
  /** Content rendered beneath the header row. */
  children?: Snippet;
}

let { secretKey, isSet, highlighted = false, onEdit, onDelete, badges, children }: Props = $props();
</script>

<div class="rounded-md border border-border px-3 py-2 space-y-1.5 {highlighted ? "bg-accent" : ""}">
  <!-- Key and badges wrap on narrow screens; the actions stay top right. -->
  <div class="flex items-start gap-2">
    <span class="flex h-7 shrink-0 items-center">
      {#if isSet}
        <CheckCircleIcon class="w-4 h-4 text-green-600 dark:text-green-400" aria-label={t("secrets.isSet")} />
      {:else}
        <CircleIcon class="w-4 h-4 text-muted-foreground" aria-label={t("secrets.notSet")} />
      {/if}
    </span>

    <div class="flex min-w-0 flex-1 flex-wrap content-start items-center gap-x-2 gap-y-1">
      <span class="min-w-0 break-all text-sm leading-7 font-medium font-mono">{secretKey}</span>
      {@render badges?.()}
    </div>

    <div class="flex shrink-0 items-center gap-1">
      {#if onEdit}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          aria-label={t("secrets.editKey", { key: secretKey })}
          title={t("common.edit")}
          onclick={onEdit}
        >
          <PencilSimpleIcon class="w-4 h-4" aria-hidden="true" />
        </Button>
      {/if}
      {#if onDelete}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="h-7 w-7 text-destructive hover:text-destructive"
          aria-label={t("secrets.deleteKey", { key: secretKey })}
          title={t("common.delete")}
          onclick={onDelete}
        >
          <TrashIcon class="w-4 h-4" aria-hidden="true" />
        </Button>
      {/if}
    </div>
  </div>

  <!-- Indented by icon width + gap, so it starts where the key starts -->
  {#if children}
    <div class="pl-6">{@render children()}</div>
  {/if}
</div>
