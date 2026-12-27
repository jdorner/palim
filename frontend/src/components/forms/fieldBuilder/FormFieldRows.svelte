<!--
  Row editor for a flat form schema (portal trigger or humanTask form): one
  collapsible card per field with name, input type, and required flag; the
  details hold label, help text, default, select options, file limits, rules
  (checked as they are typed), and reordering.
  Rows are mutated in place; `onchange` is called after every edit.
-->
<script lang="ts" module>
import { emptyFormRow, type FormFieldRow } from "$lib/schema/fieldBuilder";

/** A row plus editor-only state; the columns of a table have it too. */
export type FormRowState = FormFieldRow & { uid: number; open: boolean; columns: FormRowState[] };

let nextUid = 0;

/**
 * Adds editor state to a row and its columns.
 *
 * @param row - The row (default: an empty one)
 * @returns The row with a fresh uid, collapsed
 */
export function rowState(row: FormFieldRow = emptyFormRow()): FormRowState {
  return { ...row, columns: row.columns.map((c) => rowState(c)), uid: nextUid++, open: false };
}
</script>

<script lang="ts">
import ArrowDownIcon from "phosphor-svelte/lib/ArrowDownIcon";
import ArrowUpIcon from "phosphor-svelte/lib/ArrowUpIcon";
import CaretRightIcon from "phosphor-svelte/lib/CaretRightIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import TrashIcon from "phosphor-svelte/lib/TrashIcon";
import { Input } from "$lib/components/ui/input";
import { NativeSelect } from "$lib/components/ui/native-select";
import { t } from "$lib/i18n.svelte";
import {
  COLUMN_FIELD_TYPES,
  FORM_FIELD_TYPES,
  type FormFieldType,
  type FormRowRules,
  hasDefault,
  isFileType,
  isPlainKey,
  rowRuleNames,
  ruleProblem,
} from "$lib/schema/fieldBuilder";
import { DEFAULT_FILE_COUNT, DEFAULT_FILE_SIZE_MB, MAX_FILE_COUNT, MAX_FILE_SIZE_MB } from "$shared/forms";
import AcceptSelect from "../AcceptSelect.svelte";
import FormFieldRows from "./FormFieldRows.svelte";

interface Props {
  /** The rows (mutated in place). */
  rows: FormRowState[];
  /** Prefix for element ids. */
  idPrefix: string;
  /** Called after any change. */
  onchange: () => void;
  /** The input kinds offered (default: all; the columns of a table have fewer). */
  types?: readonly FormFieldType[];
  /** Whether the rows are the columns of a table (their rules can read `row`, and they cannot be hidden). */
  column?: boolean;
}

let { rows = $bindable(), idPrefix, onchange, types = FORM_FIELD_TYPES, column = false }: Props = $props();

function setRule(row: FormRowState, name: keyof FormRowRules, text: string) {
  row.rules[name] = text;
  onchange();
}

const iconButton =
  "shrink-0 rounded p-1 text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40";

function update(row: FormRowState, patch: Partial<FormFieldRow>) {
  Object.assign(row, patch);
  onchange();
}

const hasOptions = (type: FormFieldRow["type"]) => type === "select" || type === "multiselect";

function setType(row: FormRowState, type: FormFieldRow["type"]) {
  // A default only carries over between the text-like types.
  const textLike = (k: string) => ["text", "textarea", "email", "url", "date"].includes(k);
  const keepDefault = textLike(row.type) && textLike(type);
  update(row, {
    type,
    default: keepDefault ? row.default : "",
    options: hasOptions(type) && row.options.length === 0 ? [{ value: "", label: "" }] : row.options,
  });
  if (type === "table" && row.columns.length === 0) row.columns = [rowState()];
  if (hasOptions(type) || type === "table") row.open = true;
}

function move(index: number, delta: number) {
  const target = index + delta;
  if (target < 0 || target >= rows.length) return;
  const next = [...rows];
  [next[index], next[target]] = [next[target]!, next[index]!];
  rows = next;
  onchange();
}

function remove(index: number) {
  rows = rows.filter((_, i) => i !== index);
  onchange();
}
</script>

{#each rows as row, i (row.uid)}
  {const id = $derived(`${idPrefix}-${row.uid}`)}
  <div class="rounded-md border border-border p-1.5 flex flex-col gap-1.5">
    <div class="flex items-center gap-1">
      <button
        type="button"
        class={iconButton}
        aria-expanded={row.open}
        aria-controls="{id}-details"
        aria-label={t("fieldBuilder.details")}
        title={t("fieldBuilder.details")}
        onclick={() => (row.open = !row.open)}
      >
        <CaretRightIcon size={12} aria-hidden="true" class="transition-transform {row.open ? "rotate-90" : ""}" />
      </button>
      <Input
        class="py-1 flex-1 font-mono"
        aria-label={t("fieldBuilder.key")}
        placeholder={t("fieldBuilder.key")}
        autocomplete="off"
        spellcheck="false"
        value={row.key}
        oninput={(e) => update(row, { key: e.currentTarget.value })}
        size="sm"
      />
      <NativeSelect
        class="py-1 w-28"
        aria-label={t("fieldBuilder.type")}
        value={row.type}
        onchange={(e) => setType(row, e.currentTarget.value as FormFieldRow["type"])}
        size="sm"
      >
        {#each types as type (type)}
          <option value={type}>{t(`fieldBuilder.types.${type}`)}</option>
        {/each}
      </NativeSelect>
      <button
        type="button"
        class="shrink-0 w-6 h-6 rounded-md border text-sm font-semibold leading-none {row.required
          ? "border-destructive/50 bg-destructive/10 text-destructive"
          : "border-border text-muted-foreground hover:text-foreground"}"
        aria-pressed={row.required}
        aria-label={t("fieldBuilder.required")}
        title={t("fieldBuilder.required")}
        onclick={() => update(row, { required: !row.required })}
      >
        *
      </button>
      <button
        type="button"
        class="{iconButton} hover:text-destructive"
        aria-label={t("fieldBuilder.removeField")}
        title={t("fieldBuilder.removeField")}
        onclick={() => remove(i)}
      >
        <TrashIcon size={12} aria-hidden="true" />
      </button>
    </div>
    {#if row.key && !isPlainKey(row.key.trim())}
      <span class="text-[11px] text-muted-foreground px-1">{t("fieldBuilder.keyHint")}</span>
    {/if}

    {#if row.open}
      <div id="{id}-details" class="flex flex-col gap-1.5 pl-6">
        <div class="grid grid-cols-[5.5rem_1fr] items-center gap-x-2 gap-y-1.5">
          <label for="{id}-label" class="text-[11px] text-muted-foreground">{t("fieldBuilder.label")}</label>
          <Input
            id="{id}-label"
            class="py-1"
            placeholder={row.key}
            value={row.label}
            oninput={(e) => update(row, { label: e.currentTarget.value })}
            size="sm"
          />
          <label for="{id}-description" class="text-[11px] text-muted-foreground"
            >{t("fieldBuilder.description")}</label
          >
          <Input
            id="{id}-description"
            class="py-1"
            value={row.description}
            oninput={(e) => update(row, { description: e.currentTarget.value })}
            size="sm"
          />
          {#if hasDefault(row.type)}
            <label for="{id}-default" class="text-[11px] text-muted-foreground">{t("fieldBuilder.default")}</label>
          {/if}
          {#if isFileType(row.type)}
            <label for="{id}-accept" class="text-[11px] text-muted-foreground">{t("fieldBuilder.accept")}</label>
            <AcceptSelect
              id="{id}-accept"
              class="py-1"
              value={row.accept}
              onchange={(accept) => update(row, { accept })}
            />
            <label for="{id}-size" class="text-[11px] text-muted-foreground">{t("fieldBuilder.maxSizeMb")}</label>
            <Input
              id="{id}-size"
              class="py-1"
              type="number"
              min="1"
              max={MAX_FILE_SIZE_MB}
              step="any"
              placeholder={String(DEFAULT_FILE_SIZE_MB)}
              value={row.maxSizeMb}
              oninput={(e) => update(row, { maxSizeMb: e.currentTarget.value })}
              size="sm"
            />
            {#if row.type === "files"}
              <label for="{id}-count" class="text-[11px] text-muted-foreground">{t("fieldBuilder.maxFiles")}</label>
              <Input
                id="{id}-count"
                class="py-1"
                type="number"
                min="1"
                max={MAX_FILE_COUNT}
                placeholder={String(DEFAULT_FILE_COUNT)}
                value={row.maxFiles}
                oninput={(e) => update(row, { maxFiles: e.currentTarget.value })}
                size="sm"
              />
            {/if}
          {:else if !hasDefault(row.type)}
            <!-- No default: the form starts empty (a default can be written as JSON). -->
          {:else if row.type === "boolean"}
            <NativeSelect
              id="{id}-default"
              class="py-1"
              value={row.default}
              onchange={(e) => update(row, { default: e.currentTarget.value })}
              size="sm"
            >
              <option value="">{t("fieldBuilder.defaultNone")}</option>
              <option value="true">true</option>
              <option value="false">false</option>
            </NativeSelect>
          {:else if row.type === "select"}
            <NativeSelect
              id="{id}-default"
              class="py-1"
              value={row.default}
              onchange={(e) => update(row, { default: e.currentTarget.value })}
              size="sm"
            >
              <option value="">{t("fieldBuilder.defaultNone")}</option>
              {#each row.options.filter((o) => o.value !== "") as option (option.value)}
                <option value={option.value}>{option.label || option.value}</option>
              {/each}
            </NativeSelect>
          {:else}
            <Input
              id="{id}-default"
              class="py-1"
              type={row.type === "date" ? "date" : row.type === "number" || row.type === "integer" ? "number" : "text"}
              step={row.type === "integer" ? "1" : "any"}
              value={row.default}
              oninput={(e) => update(row, { default: e.currentTarget.value })}
              size="sm"
            />
          {/if}
        </div>

        {#if row.type === "table"}
          <div class="flex flex-col gap-1">
            <span class="text-[11px] text-muted-foreground">{t("fieldBuilder.columns")}</span>
            <FormFieldRows
              bind:rows={() => row.columns, (columns) => (row.columns = columns)}
              idPrefix="{id}-col"
              {onchange}
              types={COLUMN_FIELD_TYPES}
              column
            />
            <button
              type="button"
              class="self-start inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
              onclick={() => {
                row.columns = [...row.columns, { ...rowState(), open: true }];
                onchange();
              }}
            >
              <PlusIcon size={12} aria-hidden="true" />
              {t("fieldBuilder.addColumn")}
            </button>
          </div>
        {/if}

        {#if hasOptions(row.type)}
          <div class="flex flex-col gap-1">
            <span class="text-[11px] text-muted-foreground">{t("fieldBuilder.options")}</span>
            {#each row.options as option, oi (oi)}
              <div class="flex items-center gap-1">
                <Input
                  class="py-1 flex-1 font-mono"
                  aria-label={t("fieldBuilder.optionValue")}
                  placeholder={t("fieldBuilder.optionValue")}
                  value={option.value}
                  oninput={(e) => {
                    option.value = e.currentTarget.value;
                    onchange();
                  }}
                  size="sm"
                />
                <Input
                  class="py-1 flex-1"
                  aria-label={t("fieldBuilder.optionLabel")}
                  placeholder={t("fieldBuilder.optionLabel")}
                  value={option.label}
                  oninput={(e) => {
                    option.label = e.currentTarget.value;
                    onchange();
                  }}
                  size="sm"
                />
                <button
                  type="button"
                  class="{iconButton} hover:text-destructive"
                  aria-label={t("fieldBuilder.removeOption")}
                  title={t("fieldBuilder.removeOption")}
                  onclick={() => update(row, { options: row.options.filter((_, j) => j !== oi) })}
                >
                  <TrashIcon size={12} aria-hidden="true" />
                </button>
              </div>
            {/each}
            <button
              type="button"
              class="self-start inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
              onclick={() => update(row, { options: [...row.options, { value: "", label: "" }] })}
            >
              <PlusIcon size={12} aria-hidden="true" />
              {t("fieldBuilder.addOption")}
            </button>
          </div>
        {/if}

        <div class="flex flex-col gap-1">
          <span class="text-[11px] text-muted-foreground" id="{id}-rules">{t("fieldBuilder.rules")}</span>
          <fieldset
            class="min-w-0 grid grid-cols-[5.5rem_1fr] items-start gap-x-2 gap-y-1.5"
            aria-labelledby="{id}-rules"
          >
            {#each rowRuleNames(row.type, column) as name (name)}
              {const problem = $derived(ruleProblem(name, row.rules[name], column))}
              <label for="{id}-rule-{name}" class="pt-1.5 text-[11px] text-muted-foreground"
                >{t(`fieldBuilder.ruleNames.${name}`)}</label
              >
              <div class="flex min-w-0 flex-col gap-0.5">
                <Input
                  id="{id}-rule-{name}"
                  class="py-1 font-mono"
                  autocomplete="off"
                  spellcheck="false"
                  placeholder={t(`fieldBuilder.rulePlaceholders.${name}`)}
                  value={row.rules[name]}
                  invalid={problem !== null}
                  aria-describedby={problem ? `${id}-rule-${name}-error` : `${id}-rules-hint`}
                  oninput={(e) => setRule(row, name, e.currentTarget.value)}
                  size="sm"
                />
                {#if problem}
                  <span id="{id}-rule-{name}-error" class="text-[11px] text-destructive">{problem}</span>
                {/if}
              </div>
            {/each}
          </fieldset>
          <span id="{id}-rules-hint" class="text-[11px] text-muted-foreground">{t("fieldBuilder.rulesHint")}</span>
        </div>

        <div class="flex items-center gap-1">
          <button
            type="button"
            class={iconButton}
            disabled={i === 0}
            aria-label={t("fieldBuilder.moveUp")}
            title={t("fieldBuilder.moveUp")}
            onclick={() => move(i, -1)}
          >
            <ArrowUpIcon size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            class={iconButton}
            disabled={i === rows.length - 1}
            aria-label={t("fieldBuilder.moveDown")}
            title={t("fieldBuilder.moveDown")}
            onclick={() => move(i, 1)}
          >
            <ArrowDownIcon size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
    {/if}
  </div>
{/each}
