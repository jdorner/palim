<script lang="ts">
import { Tabs as TabsPrimitive } from "bits-ui";
import { cn } from "$lib/utils";
import { type TabsSize, tabsTriggerVariants } from "./variants";

interface Props extends TabsPrimitive.TriggerProps {
  /** `default` for page tabs, `sm` for dense panels. */
  size?: TabsSize;
}

/** One tab. Its `value` selects the `TabsContent` with the same value. */
let { class: className, size = "default", children, ...restProps }: Props = $props();
</script>

<TabsPrimitive.Trigger class={cn(tabsTriggerVariants({ size }), className)} {...restProps}>
  {@render children?.()}
</TabsPrimitive.Trigger>
