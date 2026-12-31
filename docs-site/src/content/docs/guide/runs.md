---
title: Runs and Jobs
description: Start a workflow, follow a run step by step, read results and logs, and run it again.
---

Each time a workflow starts, Palim creates a **run**. The run page shows which
steps ran, what each one returned, and what it logged. The **Job Queues** page
lists everything Palim is working on, chat answers included.

## Start a run

There are four ways to start a workflow by hand:

- **Run Workflow** on the workflow's page
- the play icon in its row on the **Workflows** page
- **Run** on a workflow card in the chat
- asking the agent in the chat

Its trigger (a schedule, a file watcher, a webhook) starts it on its own once
it is active.

**With input.** Some workflows expect input, for example the subject and text
of a support ticket. For those, the button reads **Run Workflow…** and opens a
dialog for the input as JSON. Palim fills it with the input you used last, or
an empty template with one entry per expected field. **Take from…** puts in the
template, your last input, or the input of one of the last ten runs. The arrow
next to the button offers **Run without payload**. For a workflow that expects
nothing, the arrow offers **Run with payload** instead.

In the chat the agent shows a form for the input instead (see
[Building Workflows in the Chat](/guide/workflows-in-chat/#triggers-and-inputs)).

After the start, Palim opens the new run.

## Follow a run

![A completed run of ticket-triage: the steps on the taken path are marked done, the skipped branch is greyed out](../../../assets/screenshots/workflow-run.png)

The run page shows the workflow's graph with the state of each step: a green
check for a finished step, red for a failed one. Steps on a branch the run did
not take are greyed out. The page updates while the run goes on, and the
status next to **Delete** shows the state of the whole run.

Click a step to see what happened in it:

![The panel of the classify step on the run page: status completed, and its result, a JSON object with priority and topic](../../../assets/screenshots/workflow-run-step.png)

- **Result:** what the step returned. Objects and lists appear as formatted
  JSON, text as text; the copy button copies it.
- **Logs:** what the step logged while it ran. If the step failed, the error
  appears here.

Click the **trigger** to see the input the run started with. Click a
**condition** to see how it was decided: the expression, the value it had,
the comparison, and the branch taken.

The pencil in the step's panel opens the editor with this step selected, so
you can fix a failed step right away.

Only the user who started a run and admins see its results and input. Others
see that a step finished, but not what it returned. Runs started by a trigger or
from the portal were started by nobody in particular, so only admins see their
results.

### Several runs at once

Runs do not wait for each other, and neither do the branches of a workflow
that do not depend on one another. Only agent steps may have to wait: how many
of them work at once depends on your model server.

If several runs of a workflow collect data in one place, use a
[data table](/guide/data-tables/), not a shared Excel or text file: two runs
that change the same file at the same moment can lose data. More on this in
[Parallel steps and shared data](/reference/workflows/definitions/#parallel-steps-and-shared-data).

### Waiting runs

A run can pause:

- **Waiting for a signal:** a *Wait For* step waits for an event from outside,
  for example a payment confirmation. Click the step to see what it waits for;
  **Deliver Signal** sends the event by hand, with a payload as JSON.
- **Waiting for a person** (experimental, only when the portal is enabled): a
  *Human Task* step waits for someone to answer a task in the portal. The step
  shows the task with **Open in portal**, and **Cancel task**, which fails the
  run.

A waiting run counts as yellow in the workflow list.

## Cancel, run again, delete

- **Cancel** stops a running or waiting run. It ends as failed.
- **Run again** starts a new run with the same input, using the workflow as it
  is now. The old run stays as it was. Use it after you fixed a step.
- **Delete** removes a finished run with its logs. A running run must be
  cancelled first.

The same actions appear in each row of the workflow's **Runs** tab, which lists
all its runs with start and end time and status.

## The Job Queues page

Everything Palim does runs as a job in a queue: chat answers, workflow steps
and scheduled tasks. **Job Queues** in the sidebar lists them; the number
next to it counts the jobs in the list. A workflow run appears as one entry
that groups its steps.

- Filter by **Queue** and **Status** at the top.
- **Logs** shows what a job wrote. For a workflow run, **Open run** opens its
  run page.
- **Retry** runs a failed job again (not for workflow steps: use **Run again**
  on the run page).
- **Delete completed** and **Delete failed** clear finished jobs and workflow
  runs, with their logs. Failed includes cancelled ones. This also deletes runs
  that no longer appear in the list because they have no jobs.

Failed jobs and runs stay until you delete them.
