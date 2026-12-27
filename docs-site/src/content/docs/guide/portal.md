---
title: Portal
description: Experimental end-user portal for human tasks and portal-triggered workflows.
---

The portal is the end-user app of Palim. The Palim web interface is an
operator console: everyone signed in there can read workflows, jobs, and
logs. The portal is for people who should only do their part, without
access to any of that:

- In the **task inbox** they answer what a workflow asks them: approve
  something, pick an option, or enter data.
- Under **Start** they start a workflow, typically by sending photos or
  files, such as receipts.
- Under **Requests** they follow what they sent, and read what the workflow
  tells them.

The portal is a small web app that also works well on a phone.

:::caution[Experimental feature]
The portal and human tasks are experimental. They are off by default and
need `HITL_ENABLED=true`.
:::

## Setting it up

### Turn on human tasks

Set this in `.env` and restart Palim:

```bash
HITL_ENABLED=true
```

While it is off, the workflow editor does not offer the **Human Task** step,
workflows that use one show a warning and fail when they reach it, and the
portal is not served. Existing tasks and portal accounts are kept and come
back when you turn it on again.

### Build it

`bun run setup` builds the portal together with the web interface. To build
it by hand, for example after updating Palim:

```bash
cd portal
bun install
bun run build
```

Palim then serves it at `/portal/`, e.g. `http://localhost:3000/portal/`.

The build is a static app, so you can also host `portal/dist` on any web
server. Then set `palimUrl` in `config.json` next to `index.html` to the
address of Palim, e.g. `{ "palimUrl": "https://palim.example.com" }`. Leave it
empty when the portal runs on the same address as Palim.

### Tell Palim the portal's address

Set `PORTAL_PUBLIC_URL` in `.env` to the address people open, e.g.
`https://palim.example.com/portal`. When someone with a portal account
signs in to the web interface by mistake, Palim shows them a link there.
Links to tasks, on the run page and in notifications, use it too.

## Portal accounts

Create the people who use the portal on the [Users](/guide/users-and-roles/)
page:

1. Set the **Account type** to **Portal account**. It can only use the
   portal: no web interface, no workflows, no logs.
2. Give it the built-in role **portal-user**, which lets it answer the
   tasks assigned to it.
3. To assign tasks to a group instead of single people, create a role for
   the group, e.g. `accounting`, with only portal permissions, and give it
   to the accounts. Portal accounts can't hold roles with other
   permissions.
4. To let accounts start workflows from the portal, give them a role with
   the permission `portal:start`. No built-in role for accounts has it, so
   create one, e.g. `uploaders`.

Operator accounts can use the portal too: the built-in `user` role may
answer assigned tasks, and `admin` may do everything.

## Answering tasks

After signing in, **Open** lists the tasks assigned to you, directly or
through one of your roles, with priority and due date. **Done by me** lists
the tasks you answered. The list updates by itself while the portal is
open, and the badge in the navigation counts the open tasks.

A task shows:

- its description and any details the workflow attached,
- a form, when the workflow asks for data or files. The workflow may have
  filled in some fields already, for example with what it read from a receipt;
  a value it could not use is shown below its field to be entered by hand.
  A table lists many entries at once, such as all bookings of several
  receipts: correct a cell, add or remove a row (on a phone, each row is a
  card). The form may arrange fields in groups and columns and show notes, tables,
  and files next to them, such as the receipt whose data you check: click an
  image to see it larger, download other files. A file that changed after the
  task was created is not shown. Some fields appear only when they are needed,
  or are computed from others (a total, for example) and cannot be edited;
  the server checks the answer by the same
  [rules](/reference/workflows/forms/#rules),
- a comment field, required for some tasks,
- one button per possible answer, e.g. **Approve** and **Reject**,
- **More details**, to unfold: whom it is assigned to, and its history (when it
  was created, viewed, and answered).

What you type is kept in this browser until you send the answer, so a reload
does not lose it (files have to be added again). Signing out removes it.

The first answer wins. When someone else answered or changed the task while
you had it open, the portal tells you so and your answer is not saved.
Cancelled or expired tasks can no longer be answered.

**Settings** shows who is signed in and sets the language, the
appearance (light, dark, or as the system), and how you are
[notified about tasks](#notifying-people-about-their-tasks). It also signs you out. On a
phone, you can add the portal to the home screen to use it like an app.

## Asking people from a workflow

A **Human Task** step asks a person and pauses its branch until someone
answers. The easiest way to set one up is the chat: describe the process,
e.g. "When an invoice arrives, accounting should approve or reject it; on
reject, ask for a reason." The agent offers the users and roles that can
answer tasks and asks who decides, which answers there are, and what happens
after each one. (It sees users and roles only if you may edit workflows.) To test it, you answer the task in the
portal yourself.

In the [workflow editor](/guide/workflow-editor/) the step has these
fields:

| Field               | Meaning                                                                          |
| ------------------- | -------------------------------------------------------------------------------- |
| **Title**           | Short title in the inbox                                                         |
| **Description**     | Text shown with the task (Markdown; each line break is kept)                     |
| **Assignees**       | Who may answer: **Users** and **Roles**                                          |
| **Outcomes**        | The answer buttons; without any, the task offers approve and reject. Each button can allow an incomplete form and ask for a comment |
| **Context**         | Extra details shown with the task, e.g. the amount                               |
| **Form**            | Fields the person fills in: text, e-mail, web address, date, number, yes/no, a choice, files, or a table (its columns are a field list of their own). A [layout](/reference/workflows/forms/#layout) (in the JSON view) adds groups, columns, notes, tables, and files to look at. See [Forms](/reference/workflows/forms/) |
| **Require comment** | The person must write a comment with the answer                                  |
| **Priority**        | Shown in the inbox                                                               |
| **Due in (ms)**     | When the task is due, counted from its creation. The portal shows it; the run keeps waiting |
| **Timeout (ms)**    | How long the task stays open; empty means it waits indefinitely                  |
| **On timeout**      | **fail**: the run fails. **expire**: the run continues with the answer `expired` |

**Users** and **Roles** offer the accounts and roles that exist; type to
search by username or display name. A warning sign marks a name that doesn't
exist or can't answer tasks. To take the person from the run, type a
`{{template}}` instead and press Enter.

Title, description, context, and assignees can use values of the run, such
as `{{trigger.payload.number}}`. The answer, form data, and comment become
the step's result; a **Case** step after it branches on the answer. The
editor warns when an answer has no branch.

It also warns when an assignee does not exist, is disabled, or may not answer
tasks, and when nobody has an assigned role. Such a task would fail the run or
stay open with nobody to answer it. The same goes for **Allowed roles** of a
portal trigger that nobody could use to start the workflow.

While a run waits, its run page shows the task with its assignees and due
date, and a link to open it in the portal. If none of the assignees can
answer it right now, because their account is disabled, they may not answer
tasks, or nobody has the role, the page shows a warning. The run keeps
waiting: someone with `hitl:manage` can answer or reassign the task, or an
admin changes the accounts on the Users page.

Once the task has ended, the same place shows the answer, who viewed and
answered the task and when, or why it was cancelled. The answer itself is
visible only to the person who started the run and to admins.

### Notifying people about their tasks

Palim tells everyone a task is assigned to, directly or through a role, that
it is waiting: when it is created, when it is reassigned to them, and as a
reminder when it is still open at its due time (**Due in (ms)** on the Human
Task step). You don't build anything for it in the workflow. To keep a task
quiet, switch off **Notify assignees** on the step.

To set it up, as an administrator:

1. Enable the extension [email](/extensions/email/) and select the mail
   connection it sends through.
2. Enter each person's **E-mail** address on the
   [Users](/guide/users-and-roles/#adding-a-user) page. Whoever joins a role
   later is notified about its new tasks from then on.
3. [Tell Palim the portal's address](#tell-palim-the-portals-address), so the
   messages link to the task.

Once a channel is set up, all Human Task steps use it, including those in
workflows you built earlier. Until then, nobody is notified.

People choose for themselves how they are told, or turn it off, under
**Settings** in the portal, and can send themselves a test. A message contains
the title, priority, due time and link, not the task's text or files.

A message that can't be sent is tried again for about two and a half hours and
never stops the workflow; the task stays in the portal either way. The task's
history on the run page shows who was notified, for whom it failed and why, and
whom no channel reaches. In the portal, only people who manage tasks see this.

To tell someone else than the assignees, such as a team channel or another
system, build a workflow with the trigger **Task created** or **Task due**. See
[Posting tasks elsewhere](/reference/workflows/definitions/#posting-tasks-elsewhere)
for the payload and an example.

## Starting workflows from the portal

A workflow with a **Portal Trigger** appears under **Start** in the portal,
for accounts with `portal:start`. People pick it, fill in its form, and
send. When there is only one such workflow, **Start** opens it directly.

In a file field they take photos or choose files, also several at once.
Each file is uploaded right away and shows its progress. When one fails,
e.g. because the connection was lost, they can try it again without starting
over. Sending twice, by tapping again or after a lost connection, starts only
one run.

The trigger's settings in the editor:

| Field                   | Meaning                                                    |
| ----------------------- | ---------------------------------------------------------- |
| **Title in the portal** | Defaults to the workflow name                              |
| **Description**         | Shown above the form; defaults to the workflow description |
| **Allowed roles**       | Who may start it, chosen from the existing roles; empty means everyone with `portal:start` |
| **Form fields**         | What people fill in; a new trigger starts with one field for files |

A field of type **Single file** or **Multiple files** sets which types are accepted, the
size limit per file (20 MB by default, at most 50), and how many files are
possible (20 by default, at most 50).

Sent files land in the work folder under `uploads/portal/`. The workflow
gets the form values as `{{trigger.payload.data}}` and who sent them as
`{{trigger.payload.submittedBy}}`. With a file field `receipt`, the path is
`{{trigger.payload.data.receipt.path}}`; a field for several files is a list
to run an iterator over. An agent step can then, for example, convert a
photographed receipt with the converter.

**Who the run acts as.** Portal accounts may not run workflows themselves,
so the run acts as the operator who last saved the workflow in the editor,
the same way a schedule or webhook runs as its owner. **Runs as** on the
trigger shows that account. A portal workflow that was never saved in the
editor can't be started yet; the workflow page warns about it. Editing the
workflow file does not change the binding, and the bound account can't be
deleted while workflows use it.

## Following what you sent

After sending, a short notice confirms it and the page of the request opens.
**Requests** lists all of them,
newest first. The page shows how far the request is and updates by itself:

| Status              | Meaning                                                        |
| ------------------- | -------------------------------------------------------------- |
| **In progress**     | The workflow is working on it                                  |
| **Waiting for you** | It needs an answer from you; the page shows the task right away |
| **Being reviewed**  | Someone else has to answer a task first                        |
| **Done**            | The workflow finished                                          |
| **Not completed**   | The workflow failed or was cancelled                           |

When one task after another waits for you, the page leads you through them
without going back to the inbox. People see only their own requests, and
neither the steps of the workflow, nor error messages, nor who reviews it.

To tell them more, add a
[Portal Message](/reference/step-types/portal-message/) step to the workflow,
for example "12 bookings were taken over" or the reason of a rejection, also
with files. The messages appear on the page of the request.

To ask them for something later, such as a missing document, add a Human Task
step assigned to `{{trigger.payload.submittedBy.username}}`. To answer it,
their account needs a role with `hitl:respond`, such as `portal-user`, besides
`portal:start`.

A request stands for the run it started: a run that you start again on its run
page, or that the workflow starts itself, does not appear in it. Deleting the
run deletes the request with its messages.

## Managing tasks

People with `hitl:manage` see all tasks in the portal, can answer any of
them, and can cancel or reassign them. On the run page of a waiting
workflow, they can also cancel the task. A cancelled task fails its
workflow run, and a run that fails or is deleted cancels its open tasks.

## Reference

- [Human Tasks](/reference/workflows/definitions/#human-tasks) and
  [Portal triggers](/reference/workflows/definitions/#portal-triggers-and-human-tasks):
  the step's and trigger's settings in the workflow file, and the run's data
- [Portal accounts](/reference/api-security-model/#portal-accounts) and
  [Portal API](/reference/api-security-model/#portal-api): what portal
  accounts may do, and the portal's routes
