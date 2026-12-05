import { Tabs as TabsPrimitive } from "bits-ui";
import Content from "./tabs-content.svelte";
import List from "./tabs-list.svelte";
import Trigger from "./tabs-trigger.svelte";

/** Tab container (bits-ui `Tabs.Root`): `bind:value` or `value` + `onValueChange`. */
const Root = TabsPrimitive.Root;

export { TABS_LIST_CLASS, type TabsSize, tabsTriggerVariants } from "./variants";
export { Content, Content as TabsContent, List, List as TabsList, Root, Root as Tabs, Trigger, Trigger as TabsTrigger };
