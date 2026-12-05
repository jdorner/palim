<script lang="ts">
import { Checkbox as CheckboxPrimitive } from "bits-ui";
import CheckIcon from "phosphor-svelte/lib/CheckIcon";
import MinusIcon from "phosphor-svelte/lib/MinusIcon";
import { cn } from "$lib/utils";

let {
  class: className,
  checked = $bindable(false),
  onCheckedChange,
  ...restProps
}: Omit<CheckboxPrimitive.RootProps, "class" | "checked" | "onCheckedChange" | "children" | "child"> & {
  class?: string;
  checked?: boolean;
  onCheckedChange?: (checked: boolean | "indeterminate") => void;
} = $props();
</script>

<!-- The box centres its mark with flex; the 12px mark fits inside the 16px box
     and its 1px border, so it sits in the middle at every zoom level. -->
<CheckboxPrimitive.Root
  bind:checked
  {onCheckedChange}
  class={cn(
    "peer inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-muted-foreground/50 bg-background text-primary-foreground shadow-xs transition-colors",
    "hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
    "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-muted-foreground/50",
    "data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:bg-primary",
    className,
  )}
  {...restProps}
>
  {#snippet children({ checked: isChecked, indeterminate })}
    {#if indeterminate}
      <MinusIcon size={12} weight="bold" aria-hidden="true" />
    {:else if isChecked}
      <CheckIcon size={12} weight="bold" aria-hidden="true" />
    {/if}
  {/snippet}
</CheckboxPrimitive.Root>
