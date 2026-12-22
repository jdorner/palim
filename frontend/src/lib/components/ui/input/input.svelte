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

<style>
/*
   * iOS Safari gives date and time inputs an intrinsic width wider than a phone
   * column and ignores `w-full` while the native look is on. Only on iOS
   * (`-webkit-touch-callout`), so desktop browsers keep their picker icon.
   */
@supports (-webkit-touch-callout: none) {
  input:is([type="date"], [type="datetime-local"], [type="time"], [type="month"]) {
    -webkit-appearance: none;
    appearance: none;
  }
  input::-webkit-date-and-time-value {
    /* Left like every other field; an empty value keeps the line height. */
    text-align: start;
    min-height: 1.5em;
  }
}
</style>
