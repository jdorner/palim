<script lang="ts">
import ArrowCounterClockwiseIcon from "phosphor-svelte/lib/ArrowCounterClockwiseIcon";
import MagicWandIcon from "phosphor-svelte/lib/MagicWandIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import WarningIcon from "phosphor-svelte/lib/WarningIcon";
import XIcon from "phosphor-svelte/lib/XIcon";
import { untrack } from "svelte";
import InfoTip from "$lib/components/InfoTip.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
/**
 * Edits a trigger's or step's `outputSchema` shorthand with the field builder
 * (or as JSON), plus an "Infer from last run" action that fills it from the
 * newest run's data. The schema drives template autocomplete and path
 * validation for references to this node. Empty means the built-in (trigger
 * type / step handler) schema, which is shown read-only and can be copied
 * into an editable one; a hand-authored schema notes that it replaces the
 * built-in one and warns about fields that contradict it.
 */
import { i18n, t } from "$lib/i18n.svelte";
import type { InferSource } from "$lib/schema/outputSchemaShorthand";
import { fetchInferredSchema } from "$lib/workflows/workflowEditorMeta";
import { jsonSchemaToShorthand, shorthandConflicts } from "$shared/schemaShorthand";
import type { OutputSchema, OutputSchemaShorthand } from "$shared/workflows";
import FieldListEditor from "./FieldListEditor.svelte";

interface Props {
  /** The current shorthand (undefined = none declared). */
  value: OutputSchemaShorthand | undefined;
  /** Read-only display (view mode). */
  readonly?: boolean;
  /** Saved workflow name; inference is unavailable for unsaved workflows. */
  workflowName?: string;
  /** Where to infer the schema from. */
  source: InferSource;
  /** The schema the trigger or step type provides (JSON Schema), if any. */
  builtin?: OutputSchema | null;
  /** Called with the new shorthand when it is valid. */
  onChange?: (value: OutputSchemaShorthand | undefined) => void;
}

let { value, readonly = false, workflowName, source, builtin, onChange }: Props = $props();

/** The built-in schema as shorthand (undefined when the type provides none). */
const builtinShorthand = $derived(jsonSchemaToShorthand(builtin));
/** Fields of the hand-authored schema that contradict the built-in one. */
const conflicts = $derived(value && builtinShorthand ? shorthandConflicts(value, builtinShorthand) : []);
/** The schema shown: the hand-authored one, else the built-in one. */
const shown = $derived(value ?? builtinShorthand);
/** Number of top-level fields of the shown schema. */
const fieldCount = $derived(shown ? Object.keys(shown).length : 0);

let inferStatus = $state<{ kind: "info" | "error"; message: string } | null>(null);
let inferring = $state(false);
let editorError = $state<string | null>(null);

// "Inferred from run …" no longer applies once the schema is cleared (Clear, last field removed, undo).
$effect(() => {
  if (value !== undefined) return;
  untrack(() => {
    if (inferStatus?.kind === "info") inferStatus = null;
  });
});

async function infer() {
  if (!workflowName) return;
  inferring = true;
  inferStatus = null;
  try {
    const inferred = await fetchInferredSchema(workflowName, source);
    onChange?.(inferred.shorthand);
    inferStatus = {
      kind: "info",
      message: t("outputSchema.inferredFrom", {
        id: inferred.runId.slice(0, 8),
        time: i18n.format.date(inferred.runCreatedAt),
      }),
    };
  } catch (err) {
    inferStatus = { kind: "error", message: err instanceof Error ? err.message : String(err) };
  } finally {
    inferring = false;
  }
}
</script>

{#snippet header(labelId: string | undefined, withHint: boolean)}
  <div class="flex items-center justify-between gap-2">
    <span class="inline-flex min-w-0 items-center gap-1.5">
      <span id={labelId} class="text-xs font-medium text-muted-foreground">{t("outputSchema.label")}</span>
      {#if withHint}
        <InfoTip text={t("outputSchema.hint")} />
      {/if}
      {#if !value && builtinShorthand}
        <Badge variant="outline" class="px-1.5 py-0">{t("outputSchema.builtinBadge")}</Badge>
      {/if}
    </span>
    {#if fieldCount > 0}
      <span class="shrink-0 text-xs text-muted-foreground">{t("fieldBuilder.fieldCount", { count: fieldCount })}</span>
    {/if}
  </div>
{/snippet}

{#snippet overrideNotes()}
  {#if builtinShorthand}
    <span class="text-xs text-muted-foreground">{t("outputSchema.overridesBuiltin")}</span>
  {/if}
  {#if conflicts.length > 0}
    <span class="inline-flex items-start gap-1 text-xs warning-text">
      <WarningIcon size={12} class="mt-0.5 shrink-0" aria-hidden="true" />
      {t("outputSchema.conflicts", { paths: conflicts.join(", ") })}
    </span>
  {/if}
{/snippet}

{#if readonly}
  {#if shown}
    <div class="flex flex-col gap-1.5">
      {@render header(undefined, false)}
      {#if value}
        {@render overrideNotes()}
      {/if}
      <FieldListEditor id="output-schema-view" mode="shape" value={shown} readonly />
    </div>
  {/if}
{:else}
  <div class="flex flex-col gap-1.5">
    {@render header("output-schema-editor-label", true)}
    <div class="flex flex-wrap items-center gap-1">
      {#if value}
        <Button variant="outline" size="xs" class="text-xs gap-1" onclick={() => onChange?.(undefined)}>
          {#if builtinShorthand}
            <ArrowCounterClockwiseIcon size={12} aria-hidden="true" />
            {t("outputSchema.resetToBuiltin")}
          {:else}
            <XIcon size={12} aria-hidden="true" />
            {t("outputSchema.clear")}
          {/if}
        </Button>
      {:else if builtinShorthand}
        <Button
          variant="outline"
          size="xs"
          class="text-xs gap-1"
          title={t("outputSchema.adoptTitle")}
          onclick={() => onChange?.(structuredClone(builtinShorthand))}
        >
          <PencilSimpleIcon size={12} aria-hidden="true" />
          {t("outputSchema.adopt")}
        </Button>
      {/if}
      <Button
        variant="outline"
        size="xs"
        class="text-xs gap-1"
        disabled={!workflowName || inferring}
        title={workflowName ? t("outputSchema.inferTitle") : t("outputSchema.inferDisabled")}
        onclick={infer}
      >
        <MagicWandIcon size={12} aria-hidden="true" />
        {inferring ? t("outputSchema.inferring") : t("outputSchema.infer")}
      </Button>
    </div>
    {#if !value && builtinShorthand}
      <FieldListEditor id="output-schema-builtin" mode="shape" value={builtinShorthand} readonly />
    {:else}
      {#if value}
        {@render overrideNotes()}
      {/if}
      <FieldListEditor
        id="output-schema-editor"
        labelledBy="output-schema-editor-label"
        mode="shape"
        {value}
        jsonPlaceholder={'{ "id": "string", "tags": ["string"], "meta": { "size": "number" } }'}
        onChange={(next) => onChange?.(next as OutputSchemaShorthand | undefined)}
        onError={(error) => (editorError = error)}
      />
    {/if}
    {#if inferStatus && !editorError}
      <span class="text-xs {inferStatus.kind === "error" ? "text-destructive" : "text-muted-foreground"}"
        >{inferStatus.message}</span
      >
    {/if}
  </div>
{/if}
