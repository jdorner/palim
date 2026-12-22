<!--
  Renders a form (see `shared/forms`): its layout, or the fields one below the
  other. Used by task answers and workflow launchers.
-->
<script lang="ts">
import { type FormField, type FormSpec, layoutItems } from "$shared/forms";
import FormLayout from "./FormLayout.svelte";
import type { FormUploads } from "./uploads.svelte";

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
const byKey = $derived(new Map(fields.map((f) => [f.key, f])));
</script>

<FormLayout {items} fields={byKey} bind:values {uploads} bind:errors {hints} {disabled} {fileUrl} />
