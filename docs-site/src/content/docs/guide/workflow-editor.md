---
title: The Workflow Editor
description: Find your workflows, read them as a graph, and change steps, trigger and connections in the editor.
---

The **Workflows** page lists every workflow and opens each one as a graph.
There you can read what a workflow does, start it, and change it in the
editor.

New workflows come from the chat: describe the task and the agent writes the
workflow (see [Building Workflows in the Chat](/guide/workflows-in-chat/)).
There is no button for a new, empty workflow. The editor changes workflows
that already exist.

## The workflow list

![The Workflows page: two workflows in the group Support and one under Ungrouped, each with its trigger, run counts and actions](../../../assets/screenshots/workflows-list.png)

Each row shows:

- **Name and description.** The badge **Not approved** or **Change
  pending** marks a workflow that waits for your [approval](#approval).
- **Trigger:** what starts the workflow, for example `manual`, `schedule` or
  `webhook`.
- **Automatic:** whether the workflow may start on its own. See
  [Approval](#approval).
- **Runs** by status: running (blue), waiting for a signal or a person
  (yellow), failed (red) and completed (green).
- **Actions:** start a run, or delete the workflow.

### Groups

Groups sort the list by topic, for example *Support* or *Finance*. As long as
no workflow has a group, the list is flat. Once one has, each group gets a
heading with its run counts, which you can click to collapse it, and
workflows without a group are listed under **Ungrouped**.

There is no separate step to create a group: a group exists as soon as a
workflow has its name. Give the first workflow a group in one of two ways:

- **Drag** the workflow by the handle at the start of its row. While you drag,
  the field **Drop here to create a new group** appears below the list. Drop
  the workflow there, enter the group name, and click **Move**.
- **In the editor:** open the workflow, click **Edit**, enter the name in the
  **Group** field, and save. The field suggests the groups that already
  exist.

To move a workflow to an existing group, drag it onto that group. To take it
out of its group, drag it onto **Ungrouped**, or empty the **Group** field in
the editor. With the keyboard: focus the
handle, press Space, choose the group with the arrow keys, and press Space or
Enter to drop. A group disappears when its last workflow leaves it.

A warning sign next to a group heading means at least one of its workflows
has [warnings](#warnings).

If a workflow file cannot be loaded, a box above the list names it and the
error. A version you approved earlier keeps running; a workflow without one
cannot be started until the file is fixed. Ask the agent in the chat to fix
it.

## Read a workflow

Click a workflow's name to open it. The **Definition** tab shows it as a
graph: the trigger on the left, then the steps in the order they run. A
condition step (diamond) splits the path into branches, labelled for example
`then` and `else`.

![The ticket-triage workflow as a graph: a manual trigger, an agent step, a condition, and two agent steps on its branches](../../../assets/screenshots/workflow-editor.png)

Click a step to see its details: for an agent step its prompt, tools and
skills, and the output schema, which describes the fields of its result.
For the other step types, the `{}` button in the panel header shows the
settings as JSON.

**Sidebar** at the right of the tab row switches the details between a panel
docked at the side and a panel floating beneath the selected step. Use the
controls at the bottom left of the graph to zoom and fit it to the window.

The **Runs** tab lists the workflow's runs; see
[Runs and Jobs](/guide/runs/).

## Edit a workflow

Click **Edit**. The page switches to edit mode:

- **Description and Group** appear above the graph.
- **Add a step:** click **Add Step** at the end of a path, or the **+** on a
  connection to insert a step there. A list of step types opens: plain steps
  under **Steps**, and steps that shape the flow (condition, case, iterator,
  wait for a signal) under **Control Flow**. Hover over a type to read what
  it does. Which types appear depends on the extensions
  enabled under **Settings → Extensions**; each type has a page in the
  reference, for example [Agent](/reference/step-types/agent/).
- **Connect steps:** drag from the dot on the right edge of one step to the
  dot on the left edge of another.
- **Remove** a connection or step: select it and press Backspace.
  A step can also be removed with **Remove step** at the bottom of its panel.

Click **Save** when you are done, or **Cancel** to discard all changes.

### Step settings

Click a step to edit it in its panel:

![The panel of the agent step classify in edit mode: slug, tools, skills, prompt, and an output schema with the fields priority and topic](../../../assets/screenshots/workflow-edit.png)

- **Slug:** the step's name, in lowercase letters, digits and hyphens. Other
  steps read its result as `{{steps.<slug>.result}}`. Renaming a step does
  not update those references; the warnings list then shows where they
  broke.
- **Agent steps** have a **Prompt**, and the **Tools** and **Skills** the
  agent may use in this step. A step can only run the commands of the skills
  it lists. The arrow next to the prompt's character count opens a larger
  editor.
- **Other step types** show a form for their settings. The `{}` button
  switches to editing the settings as JSON.
- **Output schema** (agent and custom steps) lists the fields the step's
  result has, for example `priority` and `topic`. With a schema the agent
  returns exactly these fields, and later steps can read them as
  `{{steps.classify.result.priority}}`. **Infer from last run** fills the
  schema from the result of the newest run.

Fields that accept `{{ }}` expressions suggest what you can insert as you
type. The tree icon in the panel header turns on **Available data**: while
the cursor is in such a field, a panel lists the trigger payload and the
results of earlier steps, your variables, and the template functions. Click
an entry to insert it at the cursor. The
[template reference](/reference/workflows/definitions/#template-expressions)
explains the expressions.

### Trigger settings

Click the trigger to change the trigger **Type** and, for schedules, file
watchers and webhooks, which one starts the workflow. A manual trigger can
have an output schema too: it describes the input the workflow expects, and
the Run button then asks for it. See
[Triggers](/guide/triggers/) for creating schedules, file watchers
and webhooks.

### Warnings

A yellow box above the graph lists problems that the workflow saves with but
that may break a run, for example a reference to a step that no longer
exists or an agent step that runs a command without the skill that provides
it. Click a warning to jump to the field. When a step uses a connection that
does not yet allow this workflow, **Allow access** adds the workflow to the
connection's consumers. The
[reference](/reference/workflows/definitions/#design-warnings) explains each
warning.

When you save with open template issues, Palim asks whether to save anyway.

### Undo and shortcuts

The arrows next to **Save** undo and redo changes. Keyboard shortcuts in edit
mode:

| Keys | Action |
| ---- | ------ |
| Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y | Undo / redo (outside text fields) |
| Ctrl+S or Ctrl+Enter | Save |
| Escape | Close the floating panel, then leave edit mode. In Available data: return to the field |
| Ctrl+Shift+Space | Show or hide Available data |

On a Mac, use Cmd instead of Ctrl.

## Approval

Palim runs only what you have approved. A workflow the agent writes, and every
change it makes to one, waits for you. A banner on the workflow's page says so
and shows the choices:

- **A new workflow:** **Approve** lets you run it by hand. **Approve and
  activate** also lets it start on its own. To test it first, approve it, click
  **Run Workflow**, and turn on **Automatic starts** when the result is right.
- **A changed workflow:** the version you approved before keeps running.
  **Approve change** replaces it with the one shown, **Discard change** puts
  the approved version back. **Show changes** lists what differs from the
  approved version, step by step, with the old and the new text.

What you save in the editor is approved at once, together with any pending
change you see there.

The switch **Automatic starts**, on the workflow's page and in the list,
pauses a workflow: while it is off, neither its trigger nor other workflows
nor the portal start it. You can still run it by hand.

Approving needs the permission `workflows:manage`. Without it, the banner says
that someone with the permission must approve, and shows no buttons. Once
approved, a workflow does what its steps say, whoever starts it; see
[Who may do what with workflows](/guide/users-and-roles/#who-may-do-what-with-workflows).
The [reference](/reference/workflows/definitions/#approval) has the details, also
on workflows from before approvals existed.

## Versions

The **Versions** tab of a workflow's page lists the versions Palim has stored,
newest first, with who approved them and when. **In use** marks the version runs
use. Versions that nobody approved are listed too, as long as a test run used
them.

- **Show changes** compares a version with the one before it.
- **Restore** goes back to a version. A dialog first shows what changes compared
  with the current file. Restoring approves the version, so runs use it at once.
  Automatic starts stay as they are, and the version keeps its number.

Restoring needs the permission `workflows:manage`.

### When the file is missing

If the file of a workflow disappears without you deleting the workflow, for
example because the agent deleted it, Palim keeps the versions and the runs. The
workflow list then names the workflow above the table:

- Its **name** opens a page with the runs that are left.
- **Restore version** writes the approved version to a new file. If none was
  approved, it takes the newest version, and restoring approves it.
- The **trash icon** deletes the workflow for good.

The list also names an approved workflow whose file is invalid. The approved
version keeps running, and restoring it overwrites the file.

## Rename a workflow

The editor can't change the name of a workflow. Ask the agent in the chat to
rename it, or change `name` in the workflow file.

Palim recognizes the renamed workflow, but nothing starts it until someone
approves the new name: secrets and connections are granted by name, so a new name
can mean other access. The workflow's page says **Renamed from** and compares it
with the approved version. When you approve it, its versions and runs move to the
new name, and its automatic starts are on again if they were on before.

Change yourself what still uses the old name:

- secrets and connections that allow only `workflow:<old name>`
- workflows that start it with a `start-workflow` step
- the workflows the [MCP server](/extensions/mcp-server/) offers, if you listed them by name

Palim recognizes a rename when the name changes within the same file, or when a
new file has the same content as one that is gone. Otherwise the old name appears
under [missing files](#when-the-file-is-missing), and the new one starts without a
history.

## Delete a workflow

**Delete** on the workflow's page, or the trash icon in the list, deletes the
workflow for good: its file, its approval, all versions, and all runs with their
logs. The dialog says how many runs and versions that are. To keep the runs, turn
off the **automatic starts** instead.

A workflow with active or waiting runs cannot be deleted. Cancel them first.
