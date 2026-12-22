<!--
  Preview of a file a task shows: images inline with a larger view, CSV/TSV as
  a table, Markdown, JSON and text; every file can be downloaded. The file is
  fetched with the portal token and shown from a `blob:` URL.
-->
<script lang="ts">
import { Markdown } from "@comark/svelte";
import { Button, Dialog, IconAction, Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@palim/ui";
import DownloadSimpleIcon from "phosphor-svelte/lib/DownloadSimpleIcon";
import FileIcon from "phosphor-svelte/lib/FileIcon";
import MagnifyingGlassMinusIcon from "phosphor-svelte/lib/MagnifyingGlassMinusIcon";
import MagnifyingGlassPlusIcon from "phosphor-svelte/lib/MagnifyingGlassPlusIcon";
import { untrack } from "svelte";
import {
  type CsvPreview,
  FILE_TABLE_PREVIEW_MAX_ROWS,
  parseCsvPreview,
  prettyJson,
  truncateText,
} from "$lib/present/fileCard";
import { createMarkdownPlugins, MARKDOWN_PARSER_OPTIONS } from "$lib/ui/markdownPlugins";
import type { TaskFile } from "$shared/forms";
import { formatByteSize, WORK_FILE_PREVIEW_MAX_BYTES, workFileExtension, workFileKind } from "$shared/workFiles";
import { ApiError, fetchFile } from "../api";
import { i18n, t } from "../i18n.svelte";

interface Props {
  /** The file. */
  file: TaskFile;
  /** Its API path. */
  url: string;
}

let { file, url }: Props = $props();

/** Largest image shown inline, in bytes (photos from phones are often several MB). */
const IMAGE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

type Preview =
  | { kind: "image"; url: string }
  | { kind: "markdown"; text: string; cut: boolean }
  | { kind: "text"; text: string; cut: boolean }
  | { kind: "csv"; table: CsvPreview }
  | { kind: "none"; reason: "type" | "size" };

/** How the file is previewed: by its type, then by its name. */
const kind = $derived.by(() => {
  if (file.mimeType.startsWith("image/")) return "image";
  if (!file.mimeType.startsWith("text/")) return "other";
  const byName = workFileKind(file.name);
  return byName === "image" || byName === "other" ? "text" : byName;
});
const limit = $derived(kind === "image" ? IMAGE_PREVIEW_MAX_BYTES : WORK_FILE_PREVIEW_MAX_BYTES);
const size = $derived(
  formatByteSize(file.size, (n) =>
    i18n.current.format.number(n, { maximumFractionDigits: 1, minimumFractionDigits: 1 }),
  ),
);

let preview = $state<Preview | null>(null);
let loading = $state(false);
let failure = $state<string | null>(null);
let downloading = $state(false);
let enlarged = $state(false);
let zoomed = $state(false);

/** Object URL of the shown image; revoked when replaced or on destroy. */
let imageUrl: string | null = null;
function setImageUrl(next: string | null) {
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = next;
}

/** Puts a failed request into words. */
function describe(err: unknown): string {
  if (err instanceof ApiError && err.status === 409) return t("form.view.changed");
  if (err instanceof ApiError && err.status === 404) return t("form.view.gone");
  return t("form.view.loadFailed", { message: err instanceof Error ? err.message : String(err) });
}

/** Turns the file's bytes into a preview. */
async function build(blob: Blob): Promise<Preview> {
  if (kind === "image") {
    const objectUrl = URL.createObjectURL(blob);
    setImageUrl(objectUrl);
    return { kind: "image", url: objectUrl };
  }
  const text = await blob.text();
  if (kind === "csv") {
    const delimiter = workFileExtension(file.name) === "tsv" ? "\t" : ",";
    return { kind: "csv", table: parseCsvPreview(text, delimiter, FILE_TABLE_PREVIEW_MAX_ROWS) };
  }
  if (kind === "markdown") return { kind: "markdown", ...truncateText(text) };
  return { kind: "text", ...truncateText(kind === "json" ? prettyJson(text) : text) };
}

let request = 0;
async function load() {
  const id = ++request;
  failure = null;
  if (kind === "other" || file.size > limit) {
    preview = { kind: "none", reason: kind === "other" ? "type" : "size" };
    return;
  }
  loading = true;
  try {
    const blob = await fetchFile(url);
    if (id !== request) return;
    preview = await build(blob);
  } catch (err) {
    if (id === request) failure = describe(err);
  } finally {
    if (id === request) loading = false;
  }
}

$effect(() => {
  void url;
  untrack(() => load());
  return () => setImageUrl(null);
});

/** Downloads the file under its name. */
async function download() {
  downloading = true;
  try {
    const objectUrl = URL.createObjectURL(await fetchFile(`${url}?download=1`));
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = file.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
  } catch (err) {
    failure = describe(err);
  } finally {
    downloading = false;
  }
}

// File texts come from the work directory: no raw HTML, `security` last.
const plugins = createMarkdownPlugins();
</script>

<div class="space-y-2 rounded-lg border p-3">
  <div class="flex items-center gap-2">
    <FileIcon size={16} class="shrink-0 text-muted-foreground" aria-hidden="true" />
    <span class="min-w-0 flex-1 truncate text-sm font-medium" title={file.name}>{file.name}</span>
    <span class="shrink-0 text-xs text-muted-foreground">{size}</span>
    <IconAction
      label={t("form.view.download", { name: file.name })}
      icon={DownloadSimpleIcon}
      disabled={downloading}
      onclick={download}
    />
  </div>

  {#if failure}
    <div class="error-card" role="alert">
      <p class="error-card-message">{failure}</p>
      <Button size="sm" variant="outline" class="mt-2" onclick={() => load()}>{t("form.file.retry")}</Button>
    </div>
  {:else if loading && !preview}
    <p class="text-sm text-muted-foreground">{t("app.loading")}</p>
  {:else if preview?.kind === "image"}
    <button
      type="button"
      class="block w-full cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={t("form.view.enlarge", { name: file.name })}
      onclick={() => {
        zoomed = false;
        enlarged = true;
      }}
    >
      <img src={preview.url} alt={file.name} class="max-h-96 w-full rounded-md border bg-muted/30 object-contain">
    </button>
    <Dialog open={enlarged} title={file.name} class="max-w-5xl" onClose={() => (enlarged = false)}>
      <div class="max-h-[75vh] overflow-auto rounded-md border bg-muted/30">
        <img
          src={preview.url}
          alt={file.name}
          class={zoomed ? "max-w-none" : "mx-auto max-h-[73vh] max-w-full object-contain"}
        >
      </div>
      {#snippet footer()}
        <Button variant="outline" onclick={() => (zoomed = !zoomed)}>
          {#if zoomed}
            <MagnifyingGlassMinusIcon class="h-4 w-4" aria-hidden="true" />
            {t("form.view.fit")}
          {:else}
            <MagnifyingGlassPlusIcon class="h-4 w-4" aria-hidden="true" />
            {t("form.view.actualSize")}
          {/if}
        </Button>
      {/snippet}
    </Dialog>
  {:else if preview?.kind === "markdown"}
    <div class="task-markdown max-h-96 overflow-auto">
      <Markdown value={preview.text} options={MARKDOWN_PARSER_OPTIONS} {plugins} />
    </div>
  {:else if preview?.kind === "text"}
    <pre
      class="max-h-96 overflow-auto rounded-md border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap"
    >{preview.text}</pre>
  {:else if preview?.kind === "csv"}
    {#if preview.table.header.length === 0}
      <p class="text-sm text-muted-foreground">{t("form.view.empty")}</p>
    {:else}
      <div class="max-h-96 overflow-auto rounded-md border">
        <Table>
          <TableHeader class="bg-muted/30">
            <TableRow>
              {#each preview.table.header as cell, i (i)}
                <TableHead class="whitespace-nowrap">{cell}</TableHead>
              {/each}
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each preview.table.rows as row, r (r)}
              <TableRow>
                {#each row as cell, c (c)}
                  <TableCell class="max-w-xs truncate" title={cell}>{cell}</TableCell>
                {/each}
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      </div>
      {#if preview.table.totalRows > preview.table.rows.length}
        <p class="text-xs text-muted-foreground">
          {t("form.view.rowsShown", { shown: preview.table.rows.length, count: preview.table.totalRows })}
        </p>
      {/if}
    {/if}
  {:else if preview?.kind === "none"}
    <p class="text-sm text-muted-foreground">
      {preview.reason === "size" ? t("form.view.tooLarge") : t("form.view.noPreview")}
    </p>
  {/if}
  {#if preview && (preview.kind === "markdown" || preview.kind === "text") && preview.cut}
    <p class="text-xs text-muted-foreground">{t("form.view.cut")}</p>
  {/if}
</div>
