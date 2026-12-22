<!--
  Renders a form (see `shared/forms`): its layout, or the fields one below the
  other. Used by task answers and workflow launchers. Evaluates the form's
  rules on every change, like the server will: hidden fields and blocks are
  not shown, computed values are written into their inputs, which cannot be
  edited, and fields a rule makes required are marked.
-->
<script lang="ts">
import { columnFields, type FormField, type FormSpec, formState, layoutItems } from "$shared/forms";
import FormLayout from "./FormLayout.svelte";
import type { FormUploads } from "./uploads.svelte";
import { collectData, inputValue } from "./values";

interface Props {
  /** The form, for its layout (null: the fields one below the other). */
  form?: FormSpec | null;
  /** The form fields to show. */
  fields: FormField[];
  /** Values by key (bound). */
  values: Record<string, unknown>;
  /** Uploads the files of file fields. */
  uploads: FormUploads;
  /** Field errors by key (bound: picking a file clears the error of its field). */
  errors?: Record<string, string>;
  /** Prefilled values that did not fit their field, by key: shown as "Recognized: …". */
  hints?: Record<string, string>;
  /** Disable all inputs. */
  disabled?: boolean;
  /** API path of a file the layout shows, by its id (null: the form shows no files). */
  fileUrl?: ((id: string) => string) | null;
}

let {
  form = null,
  fields,
  values = $bindable(),
  uploads,
  errors = $bindable({}),
  hints = {},
  disabled = false,
  fileUrl = null,
}: Props = $props();

const items = $derived(layoutItems(form, fields));
/** What the rules decide for the current input (null: the form has none). */
const rules = $derived(form ? formState(form, collectData(fields, values)) : null);
/** The fields by key, marked required while a rule requires them. */
const byKey = $derived(new Map(fields.map((f) => [f.key, rules?.required.has(f.key) ? { ...f, required: true } : f])));

/** Sets an input to a computed value, unless it already shows it. */
function show(target: Record<string, unknown>, key: string, field: FormField, value: unknown) {
  const next = inputValue(field, value === null ? undefined : value);
  if (JSON.stringify(target[key]) !== JSON.stringify(next)) target[key] = next;
}

// Computed values go into the inputs, so they are shown and kept in drafts.
$effect(() => {
  if (!rules) return;
  for (const key of rules.computed) {
    const field = byKey.get(key);
    if (field) show(values, key, field, rules.data[key]);
  }
  for (const [key, table] of rules.tables) {
    const field = byKey.get(key);
    const rows = values[key];
    const computed = rules.data[key];
    if (!field || table.computed.size === 0 || !Array.isArray(rows) || !Array.isArray(computed)) continue;
    const columns = columnFields(field).filter((c) => table.computed.has(c.key));
    for (const [r, row] of rows.entries()) {
      const cells = computed[r] as Record<string, unknown> | undefined;
      for (const column of columns) show(row, column.key, column, cells?.[column.key]);
    }
  }
});
</script>

<FormLayout {items} fields={byKey} {rules} bind:values {uploads} bind:errors {hints} {disabled} {fileUrl} />
