---
title: Triggers
description: Start workflows on a schedule, when a file arrives, or when another service calls a webhook.
---

A workflow starts by hand, or on its own when its **trigger** fires. Three
kinds of triggers start workflows automatically:

| Trigger | Starts the workflow | Example |
| ------- | ------------------- | ------- |
| **Schedule** | at fixed times or intervals | every Monday at 8:00 |
| **File watcher** | when a file appears in or changes in a folder | a new PDF in `inbox/invoices` |
| **Webhook** | when another service sends an HTTP request | a push to a GitHub repository |

Each trigger is a thing of its own with a name, listed on its page in the
sidebar: **Schedules**, **File Watchers** and **Webhooks**. A workflow points
to one of them in its trigger settings. Several workflows can use the same
trigger; it then starts all of them.

The easiest way to set one up is to say in the chat when the workflow should
run ("every weekday at 9", "when a PDF lands in inbox/invoices"). The agent
creates the trigger and connects the workflow to it (see
[Building Workflows in the Chat](/guide/workflows-in-chat/#triggers-and-inputs)).
The pages described here show what exists and let you change it.

:::note[Only approved workflows start]
A trigger starts a workflow only when you have
[approved](/guide/workflow-editor/#approval) it and its switch **Automatic
starts** is on, so a new workflow stays quiet until you say so.
:::

## Connect a workflow to a trigger

Open the workflow, click **Edit**, and click the trigger at the left of the
graph. Choose the **Type** (`schedule`, `filewatcher` or `webhook`) and pick the
schedule, watcher or webhook from the list. Save.

A link next to the trigger opens the schedule, watcher or webhook it uses.

## Schedules

![The Schedules page: a schedule that runs every 15 minutes and one with a cron pattern, with their run counts, next run and actions](../../../assets/screenshots/schedules.png)

The **Schedules** page lists every schedule:

- **Repeat:** an interval such as `every 15m`, or a cron pattern such as
  `cron: 0 8 * * 1` (Mondays at 8:00).
- **Runs:** how often it has fired, and the limit if it has one (`∞` for none).
- **Next Run** in your browser's time zone.
- The play button fires the schedule once, right now, which starts its
  workflows. This does not count toward its runs.

Schedules are created in the chat, not on this page. Ask for one, for example
"create a schedule for weekdays at 9 in Berlin time". The agent shows it as a
card with the next three run times, and you confirm it with **Create**. If you
do not name a time zone, the card uses your browser's.

A schedule cannot be edited. To change the time, delete it and create a new
one with the same Id, or ask the agent to do that.

Cron patterns have five fields: minute, hour, day of month, month, day of week.
The [scheduler reference](/reference/workflows/scheduler/#cron-syntax) has
examples.

## File watchers

![The File Watchers page: the watcher Invoice inbox on the folder inbox/invoices, for new PDF and JPG files, enabled](../../../assets/screenshots/file-watchers.png)

A file watcher watches one folder in the work directory and fires when a file
whose name matches its patterns appears, changes, or is deleted. The workflow
gets the file's path as `{{trigger.payload.filename}}`.

Click **Add File Watcher** to create one:

| Field | Meaning |
| ----- | ------- |
| **Slug** | Its identifier, for example `invoice-inbox`. Cannot be changed later. |
| **Name** | A readable name. |
| **Path** | The folder, relative to the work directory, for example `inbox/invoices`. |
| **File Patterns** | Which file names count, comma-separated, for example `*.pdf, *.jpg`. |
| **Event Types** | `new` (a file appears), `change` (it is modified), `delete` (it is removed). |
| **Recursive** | Also watch the folders inside it. |
| **Process Existing** | When the watcher starts, also fire for files that are already there. |
| **Enabled** | Whether it is active. |

The switch in the list turns a watcher off and on, the pencil edits it. Only
folders inside the work directory can be watched.

The [Document Inbox recipe](/recipes/document-inbox/) builds a complete
example: a watcher on an inbox folder that converts each new document.

## Webhooks

![The Webhooks page: the webhook GitHub pushes with its endpoint, HMAC-SHA256 authentication, enabled](../../../assets/screenshots/webhooks.png)

A webhook is an address that another service calls to start a workflow, for
example GitHub after each push or a shop system after each order. The
service sends an HTTP `POST`, usually with a JSON body; the workflow gets the
body as `{{trigger.payload}}`.

Click **Add Webhook** to create one:

| Field | Meaning |
| ----- | ------- |
| **Slug** | Its identifier, part of the address. Cannot be changed later. |
| **Name** | A readable name. |
| **Auth Type** | How Palim checks that a call is genuine (see below). |
| **Header Name** | For HMAC-SHA256 only: the header that carries the signature. Leave blank for `X-Hub-Signature-256`, the header GitHub uses. |
| **Secret** | The shared secret, at least 8 characters. When editing, leave it blank to keep the current one. |
| **Enabled** | Whether it accepts calls. |

The **Endpoint** column shows the address,
`/ext/webhooks/receive/<slug>`. The copy button next to it copies the full URL
with your server's address; enter that URL in the other service. The service
must be able to reach your Palim server.

**Auth types:**

- **HMAC-SHA256:** the service signs each request with the secret and sends the
  signature in a header. This is what GitHub, Stripe and many others do. Enter
  the same secret in both places.
- **Bearer Token:** the service sends the secret in the `Authorization`
  header, as `Bearer <secret>`. Use this for your own scripts.
- **None:** no check. Palim accepts this only in development mode
  (`NODE_ENV=development`).

Palim answers `202` when it accepted a call, `401` when the signature or token
is wrong, and `413` when the body is larger than the limit (1 MB by default).
If the caller needs a result, add a **Webhook Response** step to the workflow.
The call then waits for that step and gets its status, headers and body as the
answer. If it takes longer than 30 seconds, the caller gets an address instead
where it can fetch the answer later. See
[Answering the caller](/reference/workflows/webhooks/#answering-the-caller).

The copy icon in the **Actions** column duplicates a webhook, the pencil edits
it, and the switch turns it off and on.

In the chat, the agent can propose a webhook as a card. You enter the secret in
the card yourself or click **Generate**, so the secret never goes through the
chat.

## What an automatic run may do

A run started by a trigger does what the approved workflow says. It makes no
difference who created the trigger, and the trigger keeps working when that
person's account is disabled or deleted. Only admins see the results of such a
run, because no person started it. See
[Who may do what with workflows](/guide/users-and-roles/#who-may-do-what-with-workflows).

## Reference

The technical details, including the HTTP APIs and the commands the agent
uses, are in the reference: [Scheduler](/reference/workflows/scheduler/),
[File Watcher](/reference/workflows/filewatcher/) and
[Webhooks](/reference/workflows/webhooks/).
