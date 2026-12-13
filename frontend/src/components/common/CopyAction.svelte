<!--
  Copy action for a value the user copies and uses elsewhere (DESIGN.md
  "Identifiers, paths and code"): an `IconAction` that copies `value` and
  confirms with "Copied" (check icon, tooltip and accessible name) for a moment.
-->
<script lang="ts">
import CheckIcon from "phosphor-svelte/lib/CheckIcon";
import CopyIcon from "phosphor-svelte/lib/CopyIcon";
import { onDestroy } from "svelte";
import IconAction from "$lib/components/IconAction.svelte";
import { t } from "$lib/i18n.svelte";
import { toast } from "$lib/toast.svelte";

interface Props {
  /** The text to copy. */
  value: string;
  /** Tooltip and accessible name before copying, e.g. "Copy URL". */
  label: string;
  /** `xs` (24px, default) next to an inline chip, `sm` (36px) next to a large value. */
  size?: "xs" | "sm";
}

let { value, label, size = "xs" }: Props = $props();

/** How long the "Copied" confirmation stays. */
const CONFIRM_MS = 1500;

let copied = $state(false);
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Copies through a hidden textarea, for browsers without the Clipboard API
 * (iOS Safari, plain-HTTP origins).
 *
 * @param text - The text to copy
 * @returns Whether the browser reported success
 */
function fallbackCopy(text: string): boolean {
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand("copy");
  document.body.removeChild(textarea);
  return ok;
}

async function copy() {
  let ok: boolean;
  try {
    await navigator.clipboard.writeText(value);
    ok = true;
  } catch {
    ok = fallbackCopy(value);
  }
  if (!ok) {
    toast.error(t("common.copyFailed"));
    return;
  }
  copied = true;
  clearTimeout(timer);
  timer = setTimeout(() => (copied = false), CONFIRM_MS);
}

onDestroy(() => clearTimeout(timer));
</script>

<IconAction
  {size}
  label={copied ? t("common.copied") : label}
  icon={copied ? CheckIcon : CopyIcon}
  iconClass={copied ? "success-text" : ""}
  onclick={copy}
/>
