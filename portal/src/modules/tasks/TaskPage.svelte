<!-- The page of a single task. -->
<script lang="ts">
import ArrowLeftIcon from "phosphor-svelte/lib/ArrowLeftIcon";
import { t } from "$app/i18n.svelte";
import TaskView from "./TaskView.svelte";

let { params }: { params: Record<string, string> } = $props();
</script>

<div class="space-y-5">
  <a
    href="#/tasks"
    class="inline-flex items-center gap-1 text-sm text-muted-foreground no-underline hover:text-foreground"
  >
    <ArrowLeftIcon size={14} aria-hidden="true" />
    {t("tasks.back")}
  </a>
  <TaskView id={params.id ?? ""} />
</div>
