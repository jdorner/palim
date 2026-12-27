<script lang="ts">
import { Handle, Position } from "@xyflow/svelte";
import { t } from "$lib/i18n.svelte";
import { statusLabel } from "$lib/i18nCore";
import { type NodeStatus, statusVisual, visualForStepType } from "$lib/workflows/graph/nodeVisuals";
import { labelForStepType } from "$lib/workflows/stepTypes";

interface Props {
  data: {
    slug: string;
    type: string;
    status?: NodeStatus;
    selected?: boolean;
  };
}

let { data }: Props = $props();

let status = $derived<NodeStatus>(data.status ?? "waiting");
let isSkipped = $derived(status === "skipped");

let visual = $derived(visualForStepType(data.type));
let statusInfo = $derived(statusVisual(status));
// Text for the badge, so screen readers and accessibility snapshots see the status.
let statusText = $derived(t("graph.stepStatus", { status: statusLabel(status) }));
let typeLabel = $derived(labelForStepType(data.type));

// Selection ring takes precedence; otherwise the ring reflects run status
// (pulsing amber while waiting for the signal).
let ringClass = $derived(data.selected ? "ring-2 ring-primary" : `ring-2 ${statusInfo.ringClass}`);
</script>

<div
  class={[
    "relative flex items-center gap-2.5 w-55 rounded-xl border border-border bg-card px-3 py-2.5 shadow-sm transition-shadow hover:shadow-md",
    ringClass,
    { "opacity-50": isSkipped },
  ]}
>
  <Handle
    type="target"
    position={Position.Left}
    class="h-2.5! w-2.5! border-2! border-background! bg-muted-foreground!"
  />

  <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white {visual.tileClass}">
    <visual.icon size={18} weight="bold" aria-hidden="true" />
  </div>

  <div class="min-w-0 flex-1 text-left">
    <div class="truncate text-xs font-semibold text-foreground">{data.slug}</div>
    <div class="truncate text-[11px] text-muted-foreground">{typeLabel}</div>
  </div>

  {#if statusInfo.icon}
    {const StatusIcon = $derived(statusInfo.icon)}
    <span class="flex shrink-0" role="img" aria-label={statusText} title={statusText}>
      <StatusIcon
        size={16}
        weight="fill"
        class="{statusInfo.colorClass} {statusInfo.spin ? "animate-spin" : ""}"
        aria-hidden="true"
      />
    </span>
  {/if}

  <Handle
    type="source"
    position={Position.Right}
    class="h-2.5! w-2.5! border-2! border-background! bg-muted-foreground!"
  />
</div>
