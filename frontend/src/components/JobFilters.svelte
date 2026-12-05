<script lang="ts">
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import { queueLabel, statusLabel } from "$lib/i18nCore";
import type { JobEntry } from "../../../shared/jobs";

let {
  selectedStatuses = $bindable(new Set<string>()),
  selectedQueues = $bindable(new Set<string>()),
  jobs = [],
}: {
  selectedStatuses: Set<string>;
  selectedQueues: Set<string>;
  jobs?: JobEntry[];
} = $props();

const statuses = ["waiting", "active", "completed", "failed", "delayed", "unknown"];

/** Initial state: display all statuses */
selectedStatuses = new Set(statuses);

let allQueues = $derived([...new Set(jobs.map((j) => j.queue))].sort());

/** Track whether the user has explicitly picked a specific queue */
let userHasFiltered = $state(false);

/** Keep selectedQueues in sync when new queues appear (only if showing all) */
$effect(() => {
  if (userHasFiltered) return;
  let changed = false;
  for (const q of allQueues) {
    if (!selectedQueues.has(q)) {
      selectedQueues.add(q);
      changed = true;
    }
  }
  if (changed) selectedQueues = new Set(selectedQueues);
});

let statusValue = $derived(
  selectedStatuses.size === statuses.length ? "__all__" : (statuses.find((s) => selectedStatuses.has(s)) ?? "__all__"),
);

let queueValue = $derived(
  allQueues.length > 0 && selectedQueues.size === allQueues.length
    ? "__all__"
    : (allQueues.find((q) => selectedQueues.has(q)) ?? "__all__"),
);

function onStatusSelect(e: Event) {
  const value = (e.target as HTMLSelectElement).value;
  if (value === "__all__") {
    selectedStatuses = new Set(statuses);
  } else {
    selectedStatuses = new Set([value]);
  }
}

function onQueueSelect(e: Event) {
  const value = (e.target as HTMLSelectElement).value;
  if (value === "__all__") {
    userHasFiltered = false;
    selectedQueues = new Set(allQueues);
  } else {
    userHasFiltered = true;
    selectedQueues = new Set([value]);
  }
}
</script>

<div class="filters-section">
  <div class="filter-row">
    <label class="filter-label" for="queue-filter">{t("jobs.queueFilter")}</label>
    <NativeSelect
      id="queue-filter"
      class="w-auto max-w-full"
      value={queueValue}
      disabled={allQueues.length === 0}
      onchange={onQueueSelect}
    >
      <option value="__all__">{t("jobs.allQueues")}</option>
      {#each allQueues as queue}
        <option value={queue}>{queueLabel(queue)}</option>
      {/each}
    </NativeSelect>
  </div>

  <div class="filter-row">
    <label class="filter-label" for="status-filter">{t("jobs.statusFilter")}</label>
    <NativeSelect id="status-filter" class="w-auto max-w-full" value={statusValue} onchange={onStatusSelect}>
      <option value="__all__">{t("jobs.allStatuses")}</option>
      {#each statuses as status}
        <option value={status}>{statusLabel(status)}</option>
      {/each}
    </NativeSelect>
  </div>
</div>

<style>
.filters-section {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  gap: 0.5rem;
  padding: 1rem;
  border-radius: 0.5rem;
  margin-bottom: 1rem;
  background-color: hsl(var(--muted));
}

.filter-row {
  display: flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 0.25rem;
  padding-left: 1rem;
}

.filter-label {
  font-weight: 500;
  font-size: 0.9rem;
  min-width: 3.5rem;
}
</style>
