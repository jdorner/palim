<!--
  Picker for the users or roles a workflow names (assignees of a human task,
  allowed roles of a portal trigger). Offers the existing ones and marks those
  that do not exist or cannot act; such names stay until they are removed. Other
  names and, with `template`, `{{template}}` expressions can be typed.
-->
<script lang="ts">
import MultiSelect from "$lib/components/MultiSelect.svelte";
import { t } from "$lib/i18n.svelte";
import {
  type AssigneeAbility,
  type AssigneeKind,
  assigneeOptions,
  hasCompleteTemplate,
  hasOpenTemplate,
} from "$lib/workflows/assigneeOptions";
import type { StepTemplateContext } from "$lib/workflows/stepConfig";
import type { Assignables } from "$shared/portal";
import TemplateAutocomplete from "../../forms/TemplateAutocomplete.svelte";

interface Props {
  /** Element id of the input. */
  id: string;
  /** Whether users or roles are chosen. */
  kind: AssigneeKind;
  /** What the chosen people have to be able to do. */
  ability: AssigneeAbility;
  /** Accessible name of the input. */
  label: string;
  /** The chosen entries. */
  selected: string[];
  /** All users and roles (null while loading or not readable: names are typed then). */
  assignables: Assignables | null;
  /** Placeholder of the input. */
  placeholder?: string;
  /** Template scope; without it, templates are not supported here. */
  template?: StepTemplateContext;
  /** Dotted path of the field within the step config (template scope). */
  fieldPath?: string;
  /** Called with the changed entries. */
  onchange: (selected: string[]) => void;
}

let { id, kind, ability, label, selected, assignables, placeholder, template, fieldPath, onchange }: Props = $props();

const options = $derived(assigneeOptions(assignables, kind, ability));

let input = $state<HTMLInputElement | null>(null);

/** Text left in the field is kept when it is clearly meant as a value, not as a search. */
function addOnBlur(value: string): boolean {
  if (value === "" || hasOpenTemplate(value)) return false;
  return options.names.length === 0 || options.names.includes(value) || hasCompleteTemplate(value);
}
</script>

<MultiSelect
  {id}
  size="xs"
  {label}
  items={options.names}
  {selected}
  allowCustom
  acceptCustom={(value) => !hasOpenTemplate(value)}
  {addOnBlur}
  labelFor={options.labelFor}
  descriptionFor={options.descriptionFor}
  warningFor={options.warningFor}
  placeholder={placeholder ?? t(kind === "users" ? "assigneePicker.searchUsers" : "assigneePicker.searchRoles")}
  bind:ref={input}
  {onchange}
/>
{#if template}
  <!-- The inserted text arrives through the input event; it is added with Enter or on blur. -->
  <TemplateAutocomplete targetElement={input} {...template} {fieldPath} onChange={() => {}} />
{/if}
