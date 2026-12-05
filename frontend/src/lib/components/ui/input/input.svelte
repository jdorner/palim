<script lang="ts">
import type { HTMLInputAttributes } from "svelte/elements";
import { cn } from "$lib/utils";
import { type FieldSize, fieldVariants } from "./variants";

interface Props extends Omit<HTMLInputAttributes, "size" | "value"> {
  /** Bindable value; a number for `type="number"`. */
  value?: HTMLInputAttributes["value"];
  /** Bindable reference to the `<input>` element, e.g. to focus it. */
  ref?: HTMLInputElement | null | undefined;
  /** Field size: `default` for forms, `sm` for dense panels, `lg` for touch-first pages. */
  size?: FieldSize;
  /** Marks the field as invalid: red border and `aria-invalid`. */
  invalid?: boolean;
}

let {
  class: className,
  value = $bindable(),
  ref = $bindable(),
  size = "default",
  invalid = false,
  "aria-invalid": ariaInvalid,
  ...restProps
}: Props = $props();
</script>

<input
  bind:this={ref}
  bind:value
  class={cn(fieldVariants({ size }), className)}
  {...restProps}
  aria-invalid={invalid ? true : ariaInvalid}
>
