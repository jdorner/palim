<!-- A file field: take a photo or pick files, with preview, progress, retry, and remove per file. -->
<script lang="ts">
import { Button, IconAction } from "@palim/ui";
import ArrowClockwiseIcon from "phosphor-svelte/lib/ArrowClockwiseIcon";
import CameraIcon from "phosphor-svelte/lib/CameraIcon";
import FileIcon from "phosphor-svelte/lib/FileIcon";
import PaperclipIcon from "phosphor-svelte/lib/PaperclipIcon";
import XIcon from "phosphor-svelte/lib/XIcon";
import { type FormField, fileRules, matchesAccept } from "$shared/forms";
import { i18n, t } from "../i18n.svelte";
import type { FileItem, FormUploads } from "./uploads.svelte";

interface Props {
  /** The field (kind `file` or `files`). */
  field: FormField;
  /** The picked files. */
  items: FileItem[];
  /** Called with the new list of files. */
  onchange: (items: FileItem[]) => void;
  /** Uploads the files. */
  uploads: FormUploads;
  /** Disable all controls. */
  disabled?: boolean;
}

let { field, items, onchange, uploads, disabled = false }: Props = $props();

/** Picked files that were not taken, in words. */
let refused = $state<string[]>([]);

const rules = $derived(fileRules(field));
const full = $derived(items.length >= rules.maxFiles);
/** Whether a camera capture makes sense for the accepted types. */
const acceptsImages = $derived(matchesAccept(rules.accept, "image/jpeg", "photo.jpg"));
const size = $derived(i18n.current.format.number(rules.maxSizeMb));

const tile =
  "flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed px-3 text-sm font-medium hover:bg-accent focus-within:ring-2 focus-within:ring-ring has-disabled:pointer-events-none has-disabled:opacity-50";

/** Takes the files picked by an input and uploads those the field accepts. */
function pick(event: Event) {
  const input = event.currentTarget as HTMLInputElement;
  const picked = [...(input.files ?? [])];
  input.value = "";
  refused = [];
  const next = [...items];
  for (const file of picked) {
    if (next.length >= rules.maxFiles) {
      refused.push(t("form.file.tooMany", { limit: i18n.current.format.number(rules.maxFiles) }));
      break;
    }
    if (file.size > rules.maxSizeMb * 1024 * 1024) {
      refused.push(t("form.file.refused", { name: file.name, reason: t("form.file.tooLarge", { size }) }));
    } else if (file.size === 0) {
      refused.push(t("form.file.refused", { name: file.name, reason: t("form.file.empty") }));
    } else if (file.type && !matchesAccept(rules.accept, file.type, file.name)) {
      // Browsers may not know a type (then the server decides).
      refused.push(t("form.file.refused", { name: file.name, reason: t("form.file.wrongType") }));
    } else {
      next.push(uploads.add(field.key, file));
    }
  }
  onchange(next);
}

function remove(item: FileItem) {
  refused = [];
  uploads.remove(item);
  onchange(items.filter((other) => other !== item));
}

function formatSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1
    ? `${i18n.current.format.number(mb, { maximumFractionDigits: 1 })} MB`
    : `${i18n.current.format.number(Math.max(1, Math.round(bytes / 1024)))} KB`;
}

/** Why an upload failed. */
function failure(item: FileItem): string {
  switch (item.error?.status) {
    case 413:
      return t("form.file.tooLarge", { size });
    case 415:
      return t("form.file.wrongType");
    case 429:
      return t("form.file.quota");
    case 404:
      return t("form.file.notAvailable");
    default:
      return t("form.file.failed");
  }
}
</script>

<div class="space-y-2">
  {#if items.length > 0}
    <ul class="space-y-2">
      {#each items as item (item.key)}
        <li class="overflow-hidden rounded-md border">
          {#if item.preview && field.kind === "file"}
            <img
              src={item.preview}
              alt=""
              class="max-h-72 w-full border-b object-contain"
              onerror={() => {
                item.preview = null;
              }}
            >
          {/if}
          <div class="flex items-center gap-3 p-2">
            {#if item.preview && field.kind === "files"}
              <img
                src={item.preview}
                alt=""
                class="size-12 shrink-0 rounded object-cover"
                onerror={() => {
                  item.preview = null;
                }}
              >
            {:else if !item.preview}
              <FileIcon size={28} class="shrink-0 text-muted-foreground" aria-hidden="true" />
            {/if}
            <div class="min-w-0 flex-1 space-y-1">
              <p class="truncate text-sm font-medium">{item.file.name}</p>
              {#if item.status === "failed"}
                <p class="text-xs text-destructive" role="alert">{failure(item)}</p>
              {:else if item.status === "done"}
                <p class="text-xs text-muted-foreground">{formatSize(item.file.size)}</p>
              {:else}
                <div
                  class="h-1.5 overflow-hidden rounded-full bg-muted"
                  role="progressbar"
                  aria-label={t("form.file.uploading", { name: item.file.name })}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(item.progress * 100)}
                >
                  <div class="h-full bg-primary transition-[width]" style:width="{item.progress * 100}%"></div>
                </div>
              {/if}
            </div>
            {#if item.retryable}
              <Button type="button" size="sm" variant="outline" onclick={() => uploads.retry(item)} {disabled}>
                <ArrowClockwiseIcon size={14} aria-hidden="true" />
                {t("form.file.retry")}
              </Button>
            {/if}
            <IconAction
              label={t("form.file.remove", { name: item.file.name })}
              icon={XIcon}
              onclick={() => remove(item)}
              {disabled}
            />
          </div>
        </li>
      {/each}
    </ul>
  {/if}

  {#if !full}
    {const padding = $derived(items.length > 0 ? "py-3" : "flex-col py-6")}
    {const iconSize = $derived(items.length > 0 ? 18 : 28)}
    <div class="grid gap-2 {acceptsImages ? "grid-cols-2" : "grid-cols-1"}">
      {#if acceptsImages}
        <label class="{tile} {padding}">
          <input type="file" class="sr-only" accept="image/*" capture="environment" onchange={pick} {disabled}>
          <CameraIcon size={iconSize} aria-hidden="true" />
          {t("form.file.takePhoto")}
        </label>
      {/if}
      <label class="{tile} {padding}">
        <input
          type="file"
          class="sr-only"
          accept={rules.accept ?? undefined}
          multiple={field.kind === "files"}
          onchange={pick}
          {disabled}
        >
        <PaperclipIcon size={iconSize} aria-hidden="true" />
        {t(field.kind === "files" ? "form.file.chooseMany" : "form.file.choose")}
      </label>
    </div>
    <p class="text-xs text-muted-foreground">
      {field.kind === "files"
        ? t("form.file.hintMany", { limit: i18n.current.format.number(rules.maxFiles), size })
        : t("form.file.hint", { size })}
    </p>
  {/if}
  {#each refused as text, i (i)}
    <p class="text-xs text-destructive" role="alert">{text}</p>
  {/each}
</div>
