<!-- What the user started, newest first. -->
<script lang="ts">
import { Button } from "@palim/ui";
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import { i18n, t } from "$app/i18n.svelte";
import SubmissionStatus from "./SubmissionStatus.svelte";
import { submissions } from "./store.svelte";

// Route params (none used); declared so the page fits the module route contract.
let _props: { params: Record<string, string> } = $props();

void submissions.load();
</script>

<div class="space-y-4">
  <header class="space-y-1">
    <h2 class="text-xl font-semibold">{t("submissions.title")}</h2>
    <p class="text-sm text-muted-foreground">{t("submissions.subtitle")}</p>
  </header>

  {#if submissions.error && submissions.items.length === 0}
    <div class="error-card space-y-2" role="alert">
      <p class="error-card-message">{t("submissions.loadFailed", { message: submissions.error })}</p>
      <Button size="sm" variant="outline" onclick={() => submissions.load()}>{t("submissions.retry")}</Button>
    </div>
  {:else if !submissions.loaded}
    <p class="py-8 text-center text-sm text-muted-foreground">{t("app.loading")}</p>
  {:else if submissions.items.length === 0}
    <p class="py-8 text-center text-sm text-muted-foreground">{t("submissions.empty")}</p>
  {:else}
    <div class="space-y-2">
      {#each submissions.items as item (item.id)}
        <a
          href="#/submissions/{encodeURIComponent(item.id)}"
          class="flex items-center gap-3 rounded-lg border bg-card px-4 py-3 no-underline text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div class="min-w-0 flex-1 space-y-1">
            <span class="block truncate font-medium">{item.title}</span>
            <span class="block text-xs text-muted-foreground">{i18n.current.format.date(item.submittedAt)}</span>
          </div>
          <SubmissionStatus status={item.status} />
          <CaretRightIcon size={16} class="shrink-0 text-muted-foreground" aria-hidden="true" />
        </a>
      {/each}
    </div>
    {#if submissions.nextCursor}
      <div class="flex justify-center">
        <Button size="sm" variant="outline" disabled={submissions.loading} onclick={() => submissions.load(true)}>
          {t("submissions.loadMore")}
        </Button>
      </div>
    {/if}
  {/if}
</div>
