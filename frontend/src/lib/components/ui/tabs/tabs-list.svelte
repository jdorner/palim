<script lang="ts">
import { Tabs as TabsPrimitive } from "bits-ui";
import { cn } from "$lib/utils";
import { TABS_LIST_CLASS } from "./variants";

/** The row of tab triggers. Put actions for the active tab next to it, not inside it. */
let { class: className, children, ...restProps }: TabsPrimitive.ListProps = $props();
</script>

<TabsPrimitive.List class={cn(TABS_LIST_CLASS, className)} {...restProps}> {@render children?.()} </TabsPrimitive.List>
