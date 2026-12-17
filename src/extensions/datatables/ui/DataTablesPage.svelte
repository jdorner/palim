<script lang="ts">
/**
 * Data Tables page: routes between the table list, table view, table editor,
 * and import wizard using the page sub-path.
 *
 * Sub-paths: "" (list), "new", "import" (?table=<name>), "t/<name>" (?filters=<json>&sort=<json>,
 * the view a chat card links), "t/<name>/schema".
 */
import type { PalimHost } from "@ext/ui";
import { tableViewFromQuery } from "./api";
import ImportWizard from "./ImportWizard.svelte";
import TableForm from "./TableForm.svelte";
import TableList from "./TableList.svelte";
import TableView from "./TableView.svelte";

let { palim }: { palim: PalimHost } = $props();

let path = $state(palim.page.path);
let query = $state(palim.page.query);

$effect(() =>
  palim.page.subscribe((route) => {
    path = route.path;
    query = route.query;
  }),
);

const segments = $derived(path.split("/").filter(Boolean));
const tableName = $derived(segments[0] === "t" ? decodeURIComponent(segments[1] ?? "") : "");
const canWrite = $derived(palim.user.can("manage", "DataTable"));
/** The view a card link opens; a new one remounts the grid with it. */
const view = $derived(tableViewFromQuery(query));
const viewKey = $derived(`${tableName}?${query.get("filters") ?? ""}&${query.get("sort") ?? ""}`);
</script>

<!--
  Fills the host's page area: the table view keeps its own scroll box (so its
  scrollbars stay inside the grid border), the other views scroll as a whole.
-->
<div class="flex h-full min-h-0 flex-col p-1">
  {#if tableName && segments[2] !== "schema"}
    {#key viewKey}
      <TableView {palim} name={tableName} {canWrite} initialView={view} />
    {/key}
  {:else}
    <div class="-m-1 min-h-0 flex-1 space-y-4 overflow-auto p-1">
      {#if segments[0] === "new"}
        <TableForm {palim} />
      {:else if segments[0] === "import"}
        <ImportWizard {palim} initialTable={query.get("table") ?? ""} />
      {:else if tableName}
        {#key tableName}
          <TableForm {palim} name={tableName} />
        {/key}
      {:else}
        <TableList {palim} {canWrite} />
      {/if}
    </div>
  {/if}
</div>
