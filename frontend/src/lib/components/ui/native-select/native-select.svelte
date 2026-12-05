<script lang="ts">
import type { Snippet } from "svelte";
import type { HTMLSelectAttributes } from "svelte/elements";
import { cn } from "$lib/utils";
import { type FieldSize, fieldVariants } from "../input/variants";

interface Props extends Omit<HTMLSelectAttributes, "size" | "value" | "multiple"> {
  /** Bindable value of the selected `<option>`. */
  value?: unknown;
  /** Bindable reference to the `<select>` element. */
  ref?: HTMLSelectElement | null | undefined;
  /** Field size: `default` for forms, `sm` for dense panels, `lg` for touch-first pages. */
  size?: FieldSize;
  /** Marks the field as invalid: red border and `aria-invalid`. */
  invalid?: boolean;
  /** The `<option>` and `<optgroup>` elements. */
  children?: Snippet;
}

let {
  class: className,
  value = $bindable(),
  ref = $bindable(),
  size = "default",
  invalid = false,
  "aria-invalid": ariaInvalid,
  children,
  ...restProps
}: Props = $props();
</script>

<select
  bind:this={ref}
  bind:value
  class={cn(fieldVariants({ size }), "cursor-pointer", className)}
  {...restProps}
  aria-invalid={invalid ? true : ariaInvalid}
>
  {@render children?.()}
</select>
