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
- Under **Start** they start a workflow, typically by uploading a photo or
  a file, such as a receipt.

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
- a form, when the workflow asks for data,
- a comment field, required for some tasks,
- one button per possible answer, e.g. **Approve** and **Reject**,
- its history: when it was created, viewed, and answered.

The first answer wins. When someone else answered or changed the task while
you had it open, the portal tells you so and your answer is not saved.
Cancelled or expired tasks can no longer be answered.

**Settings** shows who is signed in and sets the language and the
appearance (light, dark, or as the system). It also signs you out. On a
phone, you can add the portal to the home screen to use it like an app.

## Asking people from a workflow

A **Human Task** step asks a person and pauses its branch until someone
answers. The easiest way to set one up is the chat: describe the process,
e.g. "When an invoice arrives, accounting should approve or reject it; on
reject, ask for a reason." The agent asks who decides, which answers there
are, and what happens after each one. To test it, you answer the task in the
portal yourself.

In the [workflow editor](/guide/workflow-editor/) the step has these
fields:

| Field               | Meaning                                                                          |
| ------------------- | -------------------------------------------------------------------------------- |
| **Title**           | Short title in the inbox                                                         |
| **Description**     | Text shown with the task (Markdown)                                              |
| **Assignees**       | Who may answer: **Users** and **Roles**                                          |
| **Outcomes**        | The answer buttons; without any, the task offers approve and reject. Each button can allow an incomplete form and ask for a comment |
| **Context**         | Extra details shown with the task, e.g. the amount                               |
| **Form**            | Fields the person fills in: text, e-mail, web address, date, number, yes/no, or a choice. See [Forms](/reference/workflows/forms/) |
| **Require comment** | The person must write a comment with the answer                                  |
| **Priority**        | Shown in the inbox                                                               |
| **Timeout (ms)**    | How long the task stays open; empty means it waits indefinitely                  |
| **On timeout**      | **fail**: the run fails. **expire**: the run continues with the answer `expired` |

Title, description, context, and assignees can use values of the run, such
as `{{trigger.payload.number}}`. The answer, form data, and comment become
the step's result; a **Case** step after it branches on the answer. The
editor warns when an answer has no branch.

While a run waits, its run page shows the task with its assignees and due
date, and a link to open it in the portal.

Palim doesn't notify the assignees of a new task yet. Add a notification
step, such as ntfy or Telegram, that runs next to the Human Task step and
tells people there is something in the portal. See
[Notifying assignees](/reference/workflows/definitions/#notifying-assignees).

## Starting workflows from the portal

A workflow with a **Portal Trigger** appears under **Start** in the portal,
for accounts with `portal:start`. People pick it, take a photo or choose a
file, fill in the optional fields, and send. When there is only one such
workflow, **Start** opens it directly.

The trigger's settings in the editor:

| Field                   | Meaning                                                    |
| ----------------------- | ---------------------------------------------------------- |
| **Title in the portal** | Defaults to the workflow name                              |
| **Description**         | Shown above the form; defaults to the workflow description |
| **Allowed roles**       | Who may start it; empty means everyone with `portal:start` |
| **Accepted files**      | Any file, images, images and PDF, or your own list         |
| **File required**       | Whether a file must be uploaded                            |
| **Max. size (MB)**      | 20 by default, at most 50                                  |
| **Form fields**         | Extra fields next to the upload, e.g. a note               |

The upload lands in the work folder under `uploads/portal/`. The workflow
gets its path as `{{trigger.payload.file.path}}`, the form values as
`{{trigger.payload.data}}`, and who sent it as
`{{trigger.payload.submittedBy}}`. An agent step can then, for example,
convert a photographed receipt with the converter.

**Who the run acts as.** Portal accounts may not run workflows themselves,
so the run acts as the operator who last saved the workflow in the editor,
the same way a schedule or webhook runs as its owner. **Runs as** on the
trigger shows that account. A portal workflow that was never saved in the
editor can't be started yet; the workflow page warns about it. Editing the
workflow file does not change the binding, and the bound account can't be
deleted while workflows use it.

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
