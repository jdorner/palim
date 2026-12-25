<!-- The `assignees` of a human task: who may answer, as users and roles. -->
<script lang="ts">
import { t } from "$lib/i18n.svelte";
import type { AssigneeKind, TaskAssignees } from "$lib/workflows/assigneeOptions";
import type { StepTemplateContext } from "$lib/workflows/stepConfig";
import type { Assignables } from "$shared/portal";
import AssigneeSelect from "./AssigneeSelect.svelte";

interface Props {
  /** The assignees as authored. */
  value: TaskAssignees;
  /** All users and roles (null while loading or not readable). */
  assignables: Assignables | null;
  /** Template scope of the step. */
  template: StepTemplateContext;
  /** Called with the changed assignees. */
  onchange: (value: TaskAssignees) => void;
}

let { value, assignables, template, onchange }: Props = $props();
</script>

{#snippet field(kind: AssigneeKind, label: string)}
  <div class="space-y-1" data-field={kind}>
    <label class="text-xs font-medium text-muted-foreground" for="assignees-{kind}">{label}</label>
    <AssigneeSelect
      id="assignees-{kind}"
      {kind}
      ability="canAnswer"
      {label}
      selected={value[kind] ?? []}
      {assignables}
      {template}
      fieldPath="assignees.{kind}"
      onchange={(selected) => onchange({ ...value, [kind]: selected })}
    />
  </div>
{/snippet}

<div class="space-y-3 rounded-md border border-border bg-muted/40 p-2">
  {@render field("users", t("builtinSteps.humanTask.assignees.users.title"))}
  {@render field("roles", t("builtinSteps.humanTask.assignees.roles.title"))}
</div>
