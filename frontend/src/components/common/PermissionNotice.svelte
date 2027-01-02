<script lang="ts">
import LockSimpleIcon from "phosphor-svelte/lib/LockSimpleIcon";
import { i18n, t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cn } from "$lib/utils";
import type { Permission } from "$shared/auth";

/**
 * Says which of the permissions a page's actions need the user lacks, so that
 * hidden actions and disabled controls explain themselves. Renders nothing for
 * a user who holds them all.
 */
interface Props {
  /** The permissions the actions on this page or tab need. */
  needs: Permission[];
  /** Extra classes, e.g. for spacing. */
  class?: string;
}

let { needs, class: className }: Props = $props();

const missing = $derived(identity.missing(needs));
</script>

{#if missing.length > 0}
  <div class={cn("info-banner", className)} role="note">
    <LockSimpleIcon class="w-4 h-4 shrink-0" aria-hidden="true" />
    <span>{t("common.missingPermissions", { permissions: i18n.format.list(missing) })}</span>
  </div>
{/if}
