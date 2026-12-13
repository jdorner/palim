<!--
  @component
  Run icon of a workflow that asks for a payload: the play icon with a small
  curly-brackets icon at its bottom right. Takes the props of a phosphor icon,
  so it can be passed as `icon` to `IconAction`.
-->
<script lang="ts">
import type { IconComponentProps } from "phosphor-svelte";
import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import PlayIcon from "phosphor-svelte/lib/PlayIcon";

let { size = 16, class: className = "", ...rest }: IconComponentProps = $props();

/** The icon's edge length in pixels. */
const px = $derived(typeof size === "number" ? size : Number.parseFloat(String(size)) || 16);
/** The brackets badge: a bit more than half the icon, never below 8 px. */
const badge = $derived(Math.max(8, Math.round(px * 0.6)));
</script>

<span class="relative inline-flex shrink-0 {className}" style:width="{px}px" style:height="{px}px">
  <PlayIcon size={px} {...rest} />
  <BracketsCurlyIcon size={badge} weight="bold" class="absolute -right-1 -bottom-1" aria-hidden="true" />
</span>
