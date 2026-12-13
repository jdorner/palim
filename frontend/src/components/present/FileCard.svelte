<script lang="ts">
import DownloadSimpleIcon from "phosphor-svelte/lib/DownloadSimpleIcon";
import FileIcon from "phosphor-svelte/lib/FileIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { i18n, t } from "$lib/i18n.svelte";
import {
  type CsvPreview,
  codeFence,
  FILE_TABLE_PREVIEW_MAX_ROWS,
  parseCsvPreview,
  prettyJson,
  truncateText,
} from "$lib/present/fileCard";
import type { PresenterProps } from "$lib/present/presenters";
import { toast } from "$lib/toast.svelte";
import { responseError } from "$lib/utils";
import { formatByteSize, workFileExtension, workFileKind } from "$shared/workFiles";
import ChatMarkdown from "../markdown/ChatMarkdown.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a file of the work directory (DESIGN.md §5.11): previews
 * images, Markdown, CSV/TSV (as a table), JSON and text, and offers a
 * download. Other files, and files too large to preview, show the summary
 * and the download.
 */
let { entry }: PresenterProps = $props();

const path = $derived(entry.ref);
const name = $derived(path.slice(path.lastIndexOf("/") + 1));
const kind = $derived(workFileKind(path));

/** What the card shows once loaded. */
type Preview =
  | { kind: "image"; url: string }
  /** `code`: the whole file is one code block, which scrolls by itself. */
  | { kind: "markdown"; markdown: string; cut: boolean; code: boolean }
  | { kind: "csv"; table: CsvPreview }
  | { kind: "none" };

let preview = $state<Preview | null>(null);
let size = $state<number | null>(null);
let tooLarge = $state(false);
let gone = $state(false);
let loading = $state(true);
let loadError = $state<string | null>(null);
let downloading = $state(false);

/** Object URL of the shown image; revoked when replaced or on destroy. */
let imageUrl: string | null = null;

/** Replaces the shown image's object URL. */
function setImageUrl(url: string | null) {
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = url;
}

/**
 * Turns the file's bytes into a preview.
 *
 * @param blob - The file
 * @returns The preview
 */
async function buildPreview(blob: Blob): Promise<Preview> {
  if (kind === "image") {
    const url = URL.createObjectURL(blob);
    setImageUrl(url);
    return { kind: "image", url };
  }
  if (kind === "other") return { kind: "none" };
  const text = await blob.text();
  if (kind === "csv") {
    const delimiter = workFileExtension(path) === "tsv" ? "\t" : ",";
    return { kind: "csv", table: parseCsvPreview(text, delimiter, FILE_TABLE_PREVIEW_MAX_ROWS) };
  }
  if (kind === "markdown") {
    const { text: shown, cut } = truncateText(text);
    return { kind: "markdown", markdown: shown, cut, code: false };
  }
  const { text: shown, cut } = truncateText(kind === "json" ? prettyJson(text) : text);
  const language = kind === "json" ? "json" : workFileExtension(path);
  return { kind: "markdown", markdown: codeFence(shown, language), cut, code: true };
}

let request = 0;
/**
 * Loads the file. Other files are not downloaded for a preview; a 413 marks
 * the file as too large.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const id = ++request;
  if (!silent) loading = true;
  try {
    const res = await authFetch(`/api/files?path=${encodeURIComponent(path)}`);
    if (id !== request) return;
    gone = res.status === 404;
    tooLarge = res.status === 413;
    if (gone) {
      preview = null;
    } else if (tooLarge) {
      size = ((await res.json().catch(() => ({}))) as { size?: number }).size ?? null;
      preview = { kind: "none" };
    } else {
      if (!res.ok) throw new Error(await responseError(res));
      const blob = await res.blob();
      if (id !== request) return;
      size = blob.size;
      preview = await buildPreview(blob);
    }
    loadError = null;
  } catch (err) {
    if (id === request && !silent) loadError = err instanceof Error ? err.message : String(err);
  } finally {
    if (id === request) loading = false;
  }
}

$effect(() => {
  void path;
  untrack(() => load());
});

const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  unsubReconnect();
  setImageUrl(null);
});

/** Downloads the file under its name. */
async function download() {
  downloading = true;
  try {
    const res = await authFetch(`/api/files?path=${encodeURIComponent(path)}&download=1`);
    if (!res.ok) throw new Error(await responseError(res));
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch (err) {
    toast.error(t("chat.present.file.downloadFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    downloading = false;
  }
}

const sizeLabel = $derived(
  size === null
    ? ""
    : formatByteSize(size, (n) => i18n.format.number(n, { maximumFractionDigits: 1, minimumFractionDigits: 1 })),
);
</script>

<PresentCard title={path} summary={entry.summary} icon={FileIcon} loading={loading && !preview && !gone} {gone}>
  {#if loadError && !preview}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if preview}
    <div class="space-y-3">
      {#if preview.kind === "image"}
        <img src={preview.url} alt={name} class="max-h-96 max-w-full rounded-md border object-contain">
      {:else if preview.kind === "markdown"}
        <!-- A code block scrolls by itself: a scrolling wrapper would add a second scrollbar. -->
        <div class={preview.code ? "file-code" : "max-h-96 overflow-auto"}>
          <ChatMarkdown content={preview.markdown} />
        </div>
        {#if preview.cut}
          <p class="text-xs text-muted-foreground">{t("chat.present.file.cut")}</p>
        {/if}
      {:else if preview.kind === "csv"}
        {#if preview.table.header.length === 0}
          <p class="text-muted-foreground">{t("chat.present.file.empty")}</p>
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
              {t("chat.present.file.rowsShown", { shown: preview.table.rows.length, count: preview.table.totalRows })}
            </p>
          {/if}
        {/if}
      {:else}
        <p class="text-muted-foreground">{entry.summary}</p>
        {#if tooLarge}
          <p class="text-xs text-muted-foreground">{t("chat.present.file.tooLarge")}</p>
        {/if}
      {/if}
      <div class="flex items-center gap-2">
        <span class="flex-1 text-xs text-muted-foreground">{sizeLabel}</span>
        <Button size="sm" variant="outline" disabled={downloading} onclick={download}>
          <DownloadSimpleIcon class="w-4 h-4" aria-hidden="true" />
          {t("chat.present.file.download")}
        </Button>
      </div>
    </div>
  {/if}
</PresentCard>

<style>
/* The code block's own scroll body, capped like the other previews (max-h-96). */
.file-code :global(.code-block__body) {
  max-height: 24rem;
}
</style>
