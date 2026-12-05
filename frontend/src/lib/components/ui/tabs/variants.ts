import { tv, type VariantProps } from "tailwind-variants";

/**
 * Underlined tab style (DESIGN.md §5.6): muted label, the selected tab in the
 * foreground color with a primary underline. Applies to bits-ui triggers
 * (`data-state="active"`), plain `role="tab"` buttons (`aria-selected="true"`)
 * and sub-page navigation links or buttons (`aria-current="page"`) alike.
 *
 * Sizes: `default` for page tabs, `sm` for dense panels and popovers.
 */
export const tabsTriggerVariants = tv({
  base: "inline-flex shrink-0 items-center gap-1 whitespace-nowrap border-b-2 border-transparent font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:border-primary data-[state=active]:text-foreground aria-selected:border-primary aria-selected:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground",
  variants: {
    size: {
      default: "px-3 py-1.5 text-sm",
      sm: "px-2 py-1 text-xs",
    },
  },
  defaultVariants: { size: "default" },
});

/** Size of a tab trigger: `default` for page tabs, `sm` for dense panels. */
export type TabsSize = NonNullable<VariantProps<typeof tabsTriggerVariants>["size"]>;

/**
 * Row of tab triggers: scrolls sideways on narrow screens instead of wrapping.
 * The grey base line is an inset shadow, so the scroll container does not clip
 * the selected tab's underline, which is drawn over it. When the row sits in a
 * wider bar that carries its own `border-b` (tabs plus actions), add `-mb-px`
 * so the underline covers the bar's border.
 */
export const TABS_LIST_CLASS =
  "flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0_var(--color-border)] [scrollbar-width:none]";
