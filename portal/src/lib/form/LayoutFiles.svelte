<!-- A `files` block of a form layout: a preview of each file the task shows. -->
<script lang="ts">
import type { TaskFile } from "$shared/forms";
import { t } from "../i18n.svelte";
import TaskFilePreview from "./TaskFilePreview.svelte";

interface Props {
  /** Heading above the files (null: "Files"). */
  title: string | null;
  /** The files. */
  files: TaskFile[];
  /** API path of a file by its id. */
  fileUrl: (id: string) => string;
}

let { title, files, fileUrl }: Props = $props();
</script>

<section class="space-y-2">
  <h4 class="text-xs font-medium text-muted-foreground">{title ?? t("form.view.files")}</h4>
  {#if files.length === 0}
    <p class="text-sm text-muted-foreground">{t("form.view.noFiles")}</p>
  {:else}
    {#each files as file (file.id)}
      <TaskFilePreview {file} url={fileUrl(file.id)} />
    {/each}
  {/if}
</section>
