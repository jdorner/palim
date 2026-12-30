---
title: Building Workflows in the Chat
description: Let the agent turn a finished chat task into a workflow, design a new workflow with you, or change an existing one.
---

A workflow does a task the same way every time: on a schedule, when a file
arrives, when another system calls a webhook, or when you start it. You do
not have to write one by hand. Describe what you want in the
[chat](/guide/chat/), and the agent writes the workflow, checks it, and
shows it to you as a card.

There are three ways to go about it.

## Turn a finished task into a workflow

Do the task in the chat once. When the result is what you want, ask the
agent to repeat it:

```text
Make that a workflow that runs every weekday at 8.
```

Other phrasings work too: "automate what we just did", "do this every
morning", "save this as a workflow".

The agent then works from what it actually did, not from your wording:

1. It lists the commands it ran for the task and drops the ones that were
   only exploration or that failed.
2. It finds the values that change from run to run, such as a date or a
   file name, and makes them the workflow's inputs.
3. It shows you a **plan**: a table with every command and what becomes of
   it, plus the inputs. Nothing is written yet. Correct the plan or agree.
4. It writes the workflow, checks it, and shows it as a workflow card. The
   workflow starts on its own only once you [approve](#approval) it.
5. It offers one **test run** with the values from the conversation. The run
   has the same side effects as a real one: files are written, messages are
   sent.

The [Quickstart](/start/quickstart/) goes through this with a daily Hacker
News summary.

![The chat after a workflow was created: the workflow card with a schedule trigger and an agent step, followed by the agent's summary](../../../assets/screenshots/quickstart-chat.png)

## Design a new workflow together

For a process you have not done in the chat yet, describe it:

```text
I need a workflow for expense approvals.
```

The agent interviews you, a few questions at a time, each with a suggested
answer you can accept with "ok": what starts the workflow, what it gets as
input, what happens with it, who decides, and what happens next. As soon as
the main path is clear, it writes the workflow and then grows it one change at a
time, showing the steps as a table after each change. Decisions such as who
approves or which choices a form offers stay yours; the agent asks instead of
guessing.

Then it suggests one test run per branch.

With the [portal](/guide/portal/) on (`HITL_ENABLED=true`), the agent also
builds workflows for people who are not operators. Describe what they submit
and who checks it:

```text
Employees upload their receipts in the portal. Accounting checks the
extracted bookings next to the receipts and approves or rejects them.
```

The agent then writes a portal trigger with a form, and a human task that
shows the prefilled entries and the files. Save such a workflow once in the
[editor](/guide/workflow-editor/): the portal starts it only after that, as
the user who saved it.

## Change an existing workflow

Name the workflow and the change:

```text
In hn-digest, also send the summary to my phone with ntfy.
```

The agent changes only what you asked for, step by step, and checks the
workflow again. You can also change a workflow in the
[editor](/guide/workflow-editor/); both work on the same file. The agent's
change waits for your approval; until then the version you approved before
keeps running.

## Approval

Nothing the agent writes goes live by itself. A workflow it creates or changes
waits for you to approve it, on the workflow card in the chat or on the
workflow's page:

- **Approve** lets it be run by hand.
- **Approve and activate** also lets its schedule, webhook, or file watcher,
  other workflows, and the portal start it.
- **Approve change** and **Discard change** appear when the agent changed a
  workflow you had approved.

The agent can test its file before you approve it, if you have the permission
`workflows:manage`. In such a **test run** the
workflow gets no secrets or connections granted to it, so steps that need them
fail. Everything else is real: messages are sent, and tasks go to the people
they are assigned to. To test a workflow with secrets, click **Approve** first
and activate it later with the switch **Automatic starts**.

The agent never approves or activates a workflow itself. Approving needs
`workflows:manage`; without it the card shows no buttons, and someone who has
the permission must approve.

## Triggers and inputs

Tell the agent when the workflow should run; it picks the trigger:

| You say                                 | Trigger                                       |
| --------------------------------------- | --------------------------------------------- |
| "every morning at 7", "every 15 minutes" | a schedule, which the agent creates first     |
| "when a file lands in inbox/"           | a file watcher on that folder                 |
| "when GitHub sends a push"              | a webhook; the card shows the URL to give the sender |
| "people submit ... in the portal"       | a portal trigger with a form (needs `HITL_ENABLED=true`) |
| nothing                                 | manual: you start it                          |

Say the time zone with a schedule ("at 7 Berlin time"); otherwise the agent
takes the server's time zone or asks.

A workflow that needs inputs, such as a ticket's subject and text, declares
them. When you ask the agent to start it, it shows a **run form** card with
the values filled in from the conversation; check them and start the run.

## Check the result

After a test run, look at what the workflow produced, not only at its status.
A step can complete while its result is an error message, for example when
it could not reach a web page. Open the run from the workflow card (**Open
run**) to see each step's result, or ask the agent to compare the result
with what the conversation produced.

The workflow card and the editor show **warnings** for shapes that run but
break on real data, such as a whole list passed to the model at once or a
step that uses a command without the skill it comes from. The agent resolves
them before it shows you the workflow; if one remains, ask it to fix it. The
[workflows reference](/reference/workflows/definitions/#design-warnings) lists
them all.

## Tips

- **Solve the task in the chat first.** A workflow built from a working
  conversation usually works on the first run; one designed from a
  description needs more rounds.
- **Name the details that matter**: the folder, the file name, the time
  zone, the format of the result.
- **Keep the model in mind.** Small local models do simple workflows well.
  Long, branching ones go better with a stronger model or in smaller steps.

## Next steps

- [The Workflow Editor](/guide/workflow-editor/): look at and change a
  workflow's steps yourself.
- [Runs and Jobs](/guide/runs/): follow a run step by step and read what
  each step returned.
- [Workflow Definitions](/reference/workflows/definitions/): the file format
  behind it, for when you want to read or write it directly.
