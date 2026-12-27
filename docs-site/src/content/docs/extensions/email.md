---
title: email
description: Notifies people by e-mail about the human tasks assigned to them.
---

The email extension tells people by e-mail that a [human task](/guide/portal/) is waiting for them. It adds the notification channel **E-Mail**: Palim uses it for everyone a task is assigned to, without a step in the workflow. It has no workflow step and no agent tool.

## Setting it up

The extension needs the experimental portal (`HITL_ENABLED=true`).

1. On the [Connections](/guide/connections-secrets-variables/) page, add a mail connection with an SMTP server, or use an existing one. Google and Microsoft connections work too when they may send mail over SMTP. Allow the extension **email** (`ext:email`) to use it.
2. Enable the extension under **Settings > Extensions** and select the connection in its settings.
3. Enter the people's e-mail addresses on the [Users](/guide/users-and-roles/#adding-a-user) page.
4. Set `PORTAL_PUBLIC_URL`, so the e-mails [link to the task](/guide/portal/#tell-palim-the-portals-address).

To check it, open **Settings** in the portal and click **Send a test**. For accounts that manage tasks, a failed test shows the mail server's answer.

## Settings

<!-- generated:settings email -->

If the user name of the connection is not an e-mail address, set the sender address. The extension shows a warning under **Settings > Extensions** when something is missing.

## What is sent

People get one e-mail when a task is created or reassigned to them, and a reminder when it is still open at its due time. It contains the title, priority, due time and a link to the task, in the language of the account (German, otherwise English). The task's text, form and files stay in the portal. Times are in the time zone `WORKFLOW_TIMEZONE`, or the server's when it is not set.

Each person gets their own e-mail, so nobody sees the other recipients. When the mail server can't be reached or refuses the e-mail for now, Palim tries again after 1, 5, 30 and 120 minutes. An address the server refuses for good is not tried again. The outcome is in the [task's history](/guide/portal/#notifying-people-about-their-tasks). If Palim is stopped while an e-mail is being sent, it may arrive twice.
