<!--
  Renders the entries of a form's layout (see `shared/forms/layout.ts`):
  fields, groups, columns, text, notices, files, and tables. Calls itself for
  groups and columns.
-->
<script lang="ts">
import { Markdown } from "@comark/svelte";
import InfoIcon from "phosphor-svelte/lib/InfoIcon";
import WarningCircleIcon from "phosphor-svelte/lib/WarningCircleIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import { createMarkdownPlugins, MARKDOWN_PARSER_OPTIONS } from "$lib/ui/markdownPlugins";
import { type FormField as Field, type LayoutItem, taskFiles } from "$shared/forms";
import FormField from "./FormField.svelte";
import FormLayout from "./FormLayout.svelte";
import LayoutFiles from "./LayoutFiles.svelte";
import LayoutTable from "./LayoutTable.svelte";
import type { FormUploads } from "./uploads.svelte";

interface Props {
  /** The entries to show. */
  items: LayoutItem[];
  /** The fields by key. */
  fields: Map<string, Field>;
  /** Values by key (bound). */
  values: Record<string, unknown>;
  /** Uploads the files of file fields. */
  uploads: FormUploads;
  /** Field errors by key (bound). */
  errors: Record<string, string>;
  /** Prefilled values that did not fit their field, by key. */
  hints: Record<string, string>;
  /** Disable all inputs. */
  disabled: boolean;
  /** API path of a file a `files` block shows, by its id (null: the form shows no files). */
  fileUrl: ((id: string) => string) | null;
}

let { items, fields, values = $bindable(), uploads, errors = $bindable(), hints, disabled, fileUrl }: Props = $props();

// Layout texts come from workflow definitions and runs: no raw HTML, `security` last.
const plugins = createMarkdownPlugins();

const noticeIcons = { info: InfoIcon, warning: WarningIcon, error: WarningCircleIcon };
const noticeClasses = {
  info: "rounded-md border border-border bg-muted/50 text-foreground",
  warning: "warning-box",
  error: "error-card error-card-message",
};

/** The grid columns of a `columns` block: its widths, else equal. */
function gridColumns(count: number, widths: number[] | undefined): string {
  const shares = widths?.length === count ? widths : Array.from({ length: count }, () => 1);
  return shares.map((w) => `minmax(0, ${w}fr)`).join(" ");
}
</script>

<div class="space-y-4">
  {#each items as item, i (typeof item === "string"
    ? `field:${item}`
    : item.type === "field"
      ? `field:${item.key}`
      : i)}
    {#if typeof item === "string" || item.type === "field"}
      {@const field = fields.get(typeof item === "string" ? item : item.key)}
      {#if field}
        <FormField
          {field}
          bind:values
          {uploads}
          bind:errors
          {hints}
          {disabled}
          options={typeof item === "string" ? {} : item}
        />
      {/if}
    {:else if item.type === "group"}
      <section class="space-y-3">
        <h4 class="border-b pb-1 text-sm font-semibold">{item.title}</h4>
        <FormLayout items={item.items} {fields} bind:values {uploads} bind:errors {hints} {disabled} {fileUrl} />
      </section>
    {:else if item.type === "columns"}
      <div class="layout-columns" style:--layout-columns={gridColumns(item.items.length, item.widths)}>
        {#each item.items as column, c (c)}
          <div class="min-w-0">
            <FormLayout items={column} {fields} bind:values {uploads} bind:errors {hints} {disabled} {fileUrl} />
          </div>
        {/each}
      </div>
    {:else if item.type === "markdown"}
      <div class="task-markdown"><Markdown value={item.text} options={MARKDOWN_PARSER_OPTIONS} {plugins} /></div>
    {:else if item.type === "notice"}
      {@const tone = item.tone ?? "info"}
      {@const Icon = noticeIcons[tone]}
      <div class="flex gap-2 px-3 py-2 text-sm {noticeClasses[tone]}" role={tone === "info" ? undefined : "note"}>
        <Icon size={16} class="mt-0.5 shrink-0" aria-hidden="true" />
        <div class="task-markdown min-w-0 flex-1">
          <Markdown value={item.text} options={MARKDOWN_PARSER_OPTIONS} {plugins} />
        </div>
      </div>
    {:else if item.type === "files"}
      {#if fileUrl}
        <LayoutFiles title={item.title ?? null} files={taskFiles(item)} {fileUrl} />
      {/if}
    {:else if item.type === "table"}
      <LayoutTable block={item} />
    {/if}
  {/each}
</div>

<style>
/* Columns side by side from the small breakpoint on; stacked on phones. */
.layout-columns {
  display: grid;
  gap: 1rem;
}
@media (min-width: 40rem) {
  .layout-columns {
    grid-template-columns: var(--layout-columns);
    align-items: start;
  }
}
</style>
