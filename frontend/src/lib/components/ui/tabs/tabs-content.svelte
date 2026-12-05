<script lang="ts">
import { Tabs as TabsPrimitive } from "bits-ui";
import { cn } from "$lib/utils";

/** The panel of one tab, shown while its trigger is selected. */
let { class: className, children, ...restProps }: TabsPrimitive.ContentProps = $props();
</script>

<TabsPrimitive.Content class={cn("focus-visible:outline-none", className)} {...restProps}>
  {@render children?.()}
</TabsPrimitive.Content>
