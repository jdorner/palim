<script lang="ts">
import GitDiffIcon from "phosphor-svelte/lib/GitDiffIcon";
import type { Snippet } from "svelte";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Dialog } from "$lib/components/ui/dialog";
import { t } from "$lib/i18n.svelte";
import { type DiffLine, diffWorkflows, type WorkflowChange } from "$lib/workflows/workflowDiff";
import { fetchVersion, type VersionRef } from "$lib/workflows/workflowVersions";

/**
 * Shows what differs between two versions of a workflow, or a version and the
 * workflow file. Loads both, so a decision offered in the footer is about
 * exactly what is shown: the footer gets the hash of the shown file.
 */
interface Props {
  /** Workflow name. */
  name: string;
  title: string;
  /** Text above the changes. */
  description?: string;
  /** The older side; `null` shows everything as new. */
  from: VersionRef | null;
  /** Workflow of the older side, when it was renamed since. */
  fromName?: string;
  /** The newer side. */
  to: VersionRef;
  /** Loads again when it changes, e.g. the hash of the file. */
  revision?: string;
  onClose: () => void;
  /** Buttons; `fileHash` is the hash of the shown file, or null while loading or when no file is shown. */
  footer?: Snippet<[fileHash: string | null]>;
}

let { name, title, description, from, fromName = name, to, revision = "", onClose, footer: actions }: Props = $props();

let changes = $state.raw<WorkflowChange[] | null>(null);
let fileHash = $state<string | null>(null);
let error = $state<string | null>(null);

$effect(() => {
  void revision;
  let outdated = false;
  changes = null;
  fileHash = null;
  error = null;
  Promise.all([from === null ? null : fetchVersion(authFetch, fromName, from), fetchVersion(authFetch, name, to)])
    .then(([before, after]) => {
      if (outdated) return;
      changes = diffWorkflows(before?.definition ?? {}, after.definition);
      fileHash = from === "file" ? (before?.hash ?? null) : to === "file" ? after.hash : null;
    })
    .catch((err) => {
      if (!outdated) error = err instanceof Error ? err.message : String(err);
    });
  return () => {
    outdated = true;
  };
});

const SIGN = { same: " ", added: "+", removed: "-", gap: "…" } as const;
const LINE_CLASS = {
  same: "text-muted-foreground",
  added: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-200",
  removed: "bg-red-500/15 text-red-800 dark:text-red-200",
  gap: "text-muted-foreground",
} as const;

function partLabel(change: WorkflowChange): string {
  if (change.part === "description") return t("workflows.changesDescription");
  if (change.part === "trigger") return t("workflows.changesTrigger");
  if (change.part === "edges") return t("workflows.changesEdges");
  return change.slug ?? "";
}

function kindLabel(kind: WorkflowChange["kind"]): string {
  if (kind === "added") return t("workflows.changesAdded");
  return kind === "removed" ? t("workflows.changesRemoved") : t("workflows.changesChanged");
}
</script>

{#snippet diff(lines: DiffLine[])}
  <pre class="overflow-x-auto rounded-md border border-border py-1 text-xs leading-relaxed"><!--
 -->{#each lines as line, i (i)}<div
        class={["px-2 whitespace-pre-wrap break-words", LINE_CLASS[line.kind]]}><span class="select-none">{SIGN[line.kind]} </span>{line.text}</div>{/each}<!--
 --></pre>
{/snippet}

<Dialog open {title} icon={GitDiffIcon} class="max-w-3xl" {onClose}>
  {#if description}
    <p class="text-sm">{description}</p>
  {/if}
  {#if error}
    <div class="error-card">
      <p class="error-card-message">{t("workflows.changesLoadFailed")}</p>
      <p class="error-card-detail">{error}</p>
    </div>
  {:else if changes === null}
    <LoadingIndicator />
  {:else if changes.length === 0}
    <p class="text-sm text-muted-foreground">{t("workflows.changesNone")}</p>
  {:else}
    {#each changes as change (`${change.part}:${change.slug ?? ""}`)}
      <section class="space-y-2">
        <h3 class="flex flex-wrap items-center gap-2 text-sm font-semibold">
          {partLabel(change)}
          {#if change.part === "step"}
            <span class="text-xs font-normal text-muted-foreground">{change.type}</span>
            <Badge variant={change.kind === "changed" ? "outline" : "secondary"}>{kindLabel(change.kind)}</Badge>
          {/if}
        </h3>
        {#each change.fields as field (field.path)}
          <div class="space-y-1">
            {#if field.path}
              <p class="text-xs text-muted-foreground"><code>{field.path}</code></p>
            {/if}
            {@render diff(field.lines)}
          </div>
        {/each}
      </section>
    {/each}
  {/if}
  {#snippet footer()}
    {@render actions?.(fileHash)}
  {/snippet}
</Dialog>
