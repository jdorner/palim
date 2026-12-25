<script lang="ts" module>
import { tv, type VariantProps } from "tailwind-variants";

export const buttonVariants = tv({
  base: "inline-flex items-center justify-center rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50",
  variants: {
    variant: {
      default: "bg-primary text-primary-foreground hover:bg-primary/90",
      destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
      outline: "border border-input bg-background hover:bg-accent hover:text-accent-foreground",
      // Secondary destructive action: outline layout, red border and text; a confirm dialog guards it
      "destructive-outline":
        "border border-destructive/60 bg-background text-destructive hover:bg-destructive/10 hover:text-destructive dark:border-red-400/60 dark:text-red-400 dark:hover:bg-red-400/10 dark:hover:text-red-400",
      secondary: "bg-secondary text-secondary-foreground hover:bg-secondary/80",
      ghost: "hover:bg-accent hover:text-accent-foreground",
      link: "text-primary underline-offset-4 hover:underline",
    },
    size: {
      default: "h-10 px-4 py-2",
      xs: "h-6 rounded-md px-3 text-xs",
      sm: "h-9 min-w-28 rounded-md p-2",
      lg: "h-11 rounded-md px-8",
      icon: "h-10 w-10",
    },
  },
  defaultVariants: {
    variant: "default",
    size: "default",
  },
});

export type ButtonVariant = VariantProps<typeof buttonVariants>["variant"];
export type ButtonSize = VariantProps<typeof buttonVariants>["size"];
</script>

<script lang="ts">
import type { Snippet } from "svelte";
import { cn } from "$lib/utils";

interface Props extends Record<string, any> {
  class?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** The rendered `<button>`, for focusing it (`bind:ref`). */
  ref?: HTMLButtonElement | null;
  children?: Snippet;
}

let {
  class: className,
  variant = "default",
  size = "default",
  ref = $bindable(null),
  children,
  ...restProps
}: Props = $props();
</script>

<button bind:this={ref} type="button" class={cn(buttonVariants({ variant, size }), className)} {...restProps}>
  {@render children?.()}
</button>
