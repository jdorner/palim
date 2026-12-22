<!--
  Field builder for the schemas the workflow editor used to take as raw JSON:
  `mode="form"` edits a form (portal trigger or humanTask form; the
  notation, versioned or plain JSON Schema, is kept), `mode="shape"` an output-schema shorthand. An "Edit as
  JSON" toggle keeps the raw view; values the rows cannot represent exactly
  open in it automatically, so no keyword is dropped. Only valid values are
  emitted; the current error (or null) is reported through `onError`.
-->
<script lang="ts">
import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import ListBulletsIcon from "phosphor-svelte/lib/ListBulletsIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import { untrack } from "svelte";
import { Button } from "$lib/components/ui/button";
import { Textarea } from "$lib/components/ui/textarea";
import { t } from "$lib/i18n.svelte";
import {
  emptyShapeRow,
  type FormFieldRow,
  formRowsToSchema,
  type RowsResult,
  type ShapeFieldRow,
  schemaToFormRows,
  shapeRowsToShorthand,
  shorthandToShapeRows,
  validateFormRows,
  validateShapeRows,
} from "$lib/schema/fieldBuilder";
import { formatShorthand, parseShorthand } from "$lib/schema/outputSchemaShorthand";
import { FORM_VERSION, isVersionedForm } from "$shared/forms";
import type { OutputSchemaShorthand } from "$shared/workflows";
import ExpandButton from "../../forms/ExpandButton.svelte";
import ExpandedTextEditor from "../../forms/ExpandedTextEditor.svelte";
import FormFieldRows, { type FormRowState, rowState } from "../../forms/fieldBuilder/FormFieldRows.svelte";
import ShapeFieldRows from "../../forms/fieldBuilder/ShapeFieldRows.svelte";
import ShapeFieldTree from "../../forms/fieldBuilder/ShapeFieldTree.svelte";

type Value = Record<string, unknown> | undefined;

interface Props {
  /** `form`: form with flat fields; `shape`: output-schema shorthand. */
  mode: "form" | "shape";
  /** The current value (undefined = none). */
  value: Value;
  /** Prefix for element ids. */
  id: string;
  /** Id of the caller's caption element, naming the field list for assistive tech. */
  labelledBy?: string;
  /** Form mode: without fields, emit an empty versioned form instead of undefined. */
  keepEmpty?: boolean;
  /** Read-only display. */
  readonly?: boolean;
  /** Placeholder of the JSON view. */
  jsonPlaceholder?: string;
  /** Called with each new valid value. */
  onChange?: (value: Value) => void;
  /** Called when the error state changes (null = valid). */
  onError?: (error: string | null) => void;
}

let {
  mode,
  value,
  id,
  labelledBy,
  keepEmpty = false,
  readonly = false,
  jsonPlaceholder,
  onChange,
  onError,
}: Props = $props();

let formRows = $state<FormRowState[]>([]);
let shapeRows = $state<ShapeFieldRow[]>([]);
let jsonMode = $state(false);
let jsonText = $state("");

/** Whether the JSON text is open in the large editor dialog. */
let jsonExpanded = $state(false);
let jsonError = $state<string | null>(null);
let rowError = $state<string | null>(null);
/** Why the current value cannot be edited as rows (null = it can). */
let fallbackReason = $state<string | null>(null);

/** The last valid value received or emitted. */
let current: Value;
/** Serialized {@link current}, to tell external changes (undo) from our own. */
let lastSynced: string | undefined;
/** The error last reported through `onError`. */
let lastReported: string | null = null;

function toRows(v: Value): RowsResult<FormFieldRow | ShapeFieldRow> {
  return mode === "form" ? schemaToFormRows(v) : shorthandToShapeRows(v as OutputSchemaShorthand | undefined);
}

function format(v: Value): string {
  if (mode === "shape") return formatShorthand(v as OutputSchemaShorthand | undefined);
  return v ? JSON.stringify(v, null, 2) : "";
}

/** Loads rows from a value; returns false (and records why) when it cannot be represented. */
function loadRows(v: Value): boolean {
  const result = toRows(v);
  if (!result.ok) {
    fallbackReason = result.reason;
    return false;
  }
  fallbackReason = null;
  if (mode === "form") {
    formRows = (result.rows as FormFieldRow[]).map((row) => rowState(row));
  } else {
    shapeRows = result.rows as ShapeFieldRow[];
  }
  return true;
}

function report(error: string | null) {
  if (error === lastReported) return;
  lastReported = error;
  onError?.(error);
}

function commit(value: Value) {
  const next = value ?? (keepEmpty ? { version: FORM_VERSION, schema: { type: "object", properties: {} } } : undefined);
  current = next;
  lastSynced = JSON.stringify(next ?? null);
  onChange?.(next);
}

$effect(() => {
  const serialized = JSON.stringify(value ?? null);
  if (serialized === lastSynced) return;
  lastSynced = serialized;
  untrack(() => {
    current = value;
    jsonText = format(value);
    jsonError = null;
    rowError = null;
    if (!loadRows(value)) jsonMode = true;
    report(null);
  });
});

function emitRows() {
  const error = mode === "form" ? validateFormRows(formRows) : validateShapeRows(shapeRows);
  rowError = error;
  report(error);
  if (error) return;
  commit(mode === "form" ? formRowsToSchema(formRows, isVersionedForm(current)) : shapeRowsToShorthand(shapeRows));
}

function onJsonInput(text: string) {
  jsonText = text;
  let next: Value;
  if (mode === "shape") {
    const result = parseShorthand(text);
    if (!result.ok) {
      jsonError = result.error;
      report(result.error);
      return;
    }
    next = result.value;
  } else if (text.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      jsonError = t("fieldBuilder.invalidJson", { error: err instanceof Error ? err.message : String(err) });
      report(jsonError);
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      jsonError = t("fieldBuilder.mustBeObject");
      report(jsonError);
      return;
    }
    next = parsed as Record<string, unknown>;
  }
  jsonError = null;
  report(null);
  const result = toRows(next);
  fallbackReason = result.ok ? null : result.reason;
  commit(next);
}

function showJson() {
  jsonText = format(current);
  jsonError = null;
  rowError = null;
  report(null);
  jsonMode = true;
}

function showRows() {
  if (jsonError || !loadRows(current)) return;
  rowError = null;
  jsonMode = false;
}

function addRow() {
  if (mode === "form") formRows = [...formRows, rowState()];
  else shapeRows = [...shapeRows, emptyShapeRow()];
}

/** Rows for the read-only view (null when the value cannot be shown as rows). */
let viewRows = $derived(readonly ? toRows(value) : null);
let formViewRows = $derived(viewRows?.ok && mode === "form" ? (viewRows.rows as FormFieldRow[]) : null);
let shapeViewRows = $derived(viewRows?.ok && mode === "shape" ? (viewRows.rows as ShapeFieldRow[]) : null);

/** Up to this many fields in total, the read-only tree starts fully expanded. */
const EXPAND_ALL_MAX_FIELDS = 12;

/**
 * Counts the fields of a row tree on all levels.
 *
 * @param rows - The rows
 * @returns The number of rows including all nested ones
 */
function countFields(rows: ShapeFieldRow[]): number {
  return rows.reduce((sum, row) => sum + 1 + countFields(row.children), 0);
}
</script>

{#if readonly}
  {#if formViewRows}
    <ul class="flex flex-col gap-0.5">
      {#each formViewRows as row (row.key)}
        <li class="text-xs">
          <span class="font-mono">{row.key}</span>{row.required ? " *" : ""}
          <span class="text-muted-foreground">{t(`fieldBuilder.types.${row.type}`)}</span>
          {#if row.label}
            <span class="text-muted-foreground">· {row.label}</span>
          {/if}
          {#if row.type === "table"}
            <span class="text-muted-foreground">({row.columns.map((c) => c.key).join(", ")})</span>
          {/if}
          {#if Object.values(row.rules).some((rule) => rule.trim() !== "")}
            <span class="text-muted-foreground">· {t("fieldBuilder.rules")}</span>
          {/if}
        </li>
      {/each}
    </ul>
  {:else if shapeViewRows}
    <div class="rounded-md border border-border bg-muted/30 px-2 py-1">
      <ShapeFieldTree rows={shapeViewRows} defaultOpen={countFields(shapeViewRows) <= EXPAND_ALL_MAX_FIELDS} />
    </div>
  {:else}
    <pre
      class="text-xs font-mono whitespace-pre-wrap wrap-break-word bg-muted p-3 rounded max-h-64 overflow-y-auto"
    >{format(value)}</pre>
  {/if}
{:else}
  <fieldset class="flex flex-col gap-1.5 min-w-0" aria-labelledby={labelledBy}>
    {#if jsonMode}
      {#if fallbackReason}
        <span class="text-xs text-muted-foreground">{t("fieldBuilder.jsonFallback", { reason: fallbackReason })}</span>
      {/if}
      <Textarea
        aria-label={t("fieldBuilder.editAsJson")}
        class="min-h-24 max-h-80 font-mono"
        rows={6}
        spellcheck="false"
        placeholder={jsonPlaceholder}
        value={jsonText}
        oninput={(e) => onJsonInput(e.currentTarget.value)}
        size="sm"
      />
    {:else if mode === "form"}
      <FormFieldRows bind:rows={formRows} idPrefix={id} onchange={emitRows} />
    {:else}
      <ShapeFieldRows bind:rows={shapeRows} onchange={emitRows} />
    {/if}

    <div class="flex items-center justify-between gap-2">
      {#if jsonMode}
        <ExpandButton label={t("fieldBuilder.editAsJson")} onclick={() => (jsonExpanded = true)} />
      {:else}
        <Button variant="outline" size="xs" class="text-xs gap-1" onclick={addRow}>
          <PlusIcon size={12} aria-hidden="true" />
          {t("fieldBuilder.addField")}
        </Button>
      {/if}
      {#if jsonMode}
        <Button
          variant="outline"
          size="xs"
          class="text-xs gap-1"
          disabled={!!jsonError || !!fallbackReason}
          onclick={showRows}
        >
          <ListBulletsIcon size={12} aria-hidden="true" />
          {t("fieldBuilder.editAsRows")}
        </Button>
      {:else}
        <Button variant="outline" size="xs" class="text-xs gap-1" onclick={showJson}>
          <BracketsCurlyIcon size={12} aria-hidden="true" />
          {t("fieldBuilder.editAsJson")}
        </Button>
      {/if}
    </div>

    {#if jsonMode ? jsonError : rowError}
      <span class="text-xs text-destructive">{jsonMode ? jsonError : rowError}</span>
    {/if}
  </fieldset>
  {#if jsonMode && jsonExpanded}
    <ExpandedTextEditor
      title={t("fieldBuilder.editAsJson")}
      value={jsonText}
      oninput={onJsonInput}
      onClose={() => (jsonExpanded = false)}
      placeholder={jsonPlaceholder}
    />
  {/if}
{/if}
