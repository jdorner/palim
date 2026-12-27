<!--
  One submission: how far it is, what the workflow told the user, and the next
  task when it waits for them. Updates by itself, so the user is led from task
  to task without going back to the inbox.
-->
<script lang="ts">
import { Markdown } from "@comark/svelte";
import { Button } from "@palim/ui";
import breaks from "comark/plugins/breaks";
import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";
import { ApiError } from "$app/api";
import TaskFilePreview from "$app/form/TaskFilePreview.svelte";
import { i18n, t } from "$app/i18n.svelte";
import { createMarkdownPlugins, MARKDOWN_PARSER_OPTIONS } from "$lib/ui/markdownPlugins";
import type { PortalSubmissionDetail } from "$shared/portal";
import TaskView from "../tasks/TaskView.svelte";
import SubmissionStatus from "./SubmissionStatus.svelte";
import { submissions } from "./store.svelte";

let { params }: { params: Record<string, string> } = $props();

let submission = $state<PortalSubmissionDetail | null>(null);
let loadError = $state<string | null>(null);

const id = $derived(params.id ?? "");

// Message texts hold values of runs: no raw HTML, `security` last. Line breaks are kept, as in tasks.
const plugins = createMarkdownPlugins([breaks()]);

let request = 0;
async function load(target: string) {
  const current = ++request;
  try {
    const next = await submissions.fetch(target);
    if (current !== request) return;
    submission = next;
    loadError = null;
  } catch (err) {
    if (current !== request) return;
    const gone = err instanceof ApiError && err.status === 404;
    // A failed refresh keeps what is shown (and a half-filled task).
    if (gone) submission = null;
    loadError = gone
      ? t("submissions.notAvailable")
      : t("submissions.loadFailed", { message: err instanceof Error ? err.message : String(err) });
  }
}

$effect(() => {
  void load(id);
});

$effect(() => {
  const change = submissions.changed;
  if (change && (change.id === null || change.id === id)) void load(id);
});

/** API path of a file of a message. */
const fileUrl = (fileId: string) =>
  `/api/portal/submissions/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`;
</script>

<div class="space-y-5">
  <a
    href="#/submissions"
    class="inline-flex items-center gap-1 text-sm text-muted-foreground no-underline hover:text-foreground"
  >
    <ArrowLeftIcon size={14} aria-hidden="true" />
    {t("submissions.back")}
  </a>

  {#if loadError}
    <div class="error-card space-y-2" role="alert">
      <p class="error-card-message">{loadError}</p>
      <Button size="sm" variant="outline" onclick={() => load(id)}>{t("submissions.retry")}</Button>
    </div>
  {/if}

  {#if submission}
    {const next = $derived(submission.tasks[0])}
    <header class="space-y-2">
      <h2 class="text-xl font-semibold leading-tight">{submission.title}</h2>
      <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <SubmissionStatus status={submission.status} />
        <span>{t("submissions.sentAt", { time: i18n.current.format.date(submission.submittedAt) })}</span>
      </div>
      <p class="text-sm text-muted-foreground" role="status">
        {t(`submissions.statusText.${submission.status}`)}
      </p>
    </header>

    {#if submission.messages.length > 0}
      <section class="space-y-3">
        <h3 class="text-sm font-semibold">{t("submissions.messages")}</h3>
        {#each submission.messages as message (message.id)}
          <article class="space-y-3 rounded-lg border p-4">
            <p class="text-xs text-muted-foreground">{i18n.current.format.date(message.at)}</p>
            {#if message.body}
              <div class="task-markdown">
                <Markdown value={message.body} options={MARKDOWN_PARSER_OPTIONS} {plugins} />
              </div>
            {/if}
            {#each message.files as file (file.id)}
              <TaskFilePreview {file} url={fileUrl(file.id)} />
            {/each}
          </article>
        {/each}
      </section>
    {/if}

    {#if next}
      <hr>
      {#key next.id}
        <TaskView id={next.id} embedded />
      {/key}
    {/if}
  {:else if !loadError}
    <p class="py-8 text-center text-sm text-muted-foreground">{t("app.loading")}</p>
  {/if}
</div>
