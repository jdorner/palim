import { tv, type VariantProps } from "tailwind-variants";

/**
 * Shared look of the text fields `Input`, `Textarea` and `NativeSelect`: one
 * border, one focus ring, one disabled and one invalid state for every form.
 *
 * Sizes: `default` for forms and dialogs, `sm` for dense panels (the workflow
 * step panel, editor rows), `lg` for touch-first pages (portal, login): 16px
 * text on small screens keeps mobile browsers from zooming into the field.
 */
export const fieldVariants = tv({
  base: "block w-full min-w-0 rounded-md border border-input bg-background text-foreground transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 aria-[invalid=true]:border-destructive",
  variants: {
    size: {
      default: "px-3 py-1.5 text-sm",
      sm: "px-2 py-1.5 text-xs",
      lg: "px-3 py-2 text-base sm:text-sm",
    },
  },
  defaultVariants: { size: "default" },
});

/** Size of a text field: `default`, `sm` (dense panels) or `lg` (touch-first pages). */
export type FieldSize = NonNullable<VariantProps<typeof fieldVariants>["size"]>;
