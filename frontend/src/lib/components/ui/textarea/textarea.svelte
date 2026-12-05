<script lang="ts">
import type { HTMLTextareaAttributes } from "svelte/elements";
import { cn } from "$lib/utils";
import { type FieldSize, fieldVariants } from "../input/variants";

interface Props extends Omit<HTMLTextareaAttributes, "value"> {
  /** Bindable value. Typed like `Input`'s, so a field of a loosely typed record can be bound. */
  value?: any;
  /** Bindable reference to the `<textarea>` element, e.g. to focus it. */
  ref?: HTMLTextAreaElement | null | undefined;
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

<textarea
  bind:this={ref}
  bind:value
  class={cn(fieldVariants({ size }), "resize-y", className)}
  {...restProps}
  aria-invalid={invalid ? true : ariaInvalid}
></textarea>
