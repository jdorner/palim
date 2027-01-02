---
title: Users and Roles
description: Sign in to Palim, add accounts for other people, and control what each of them may change with roles.
---

Palim always requires a login. Every person who uses it gets their own
account, and the account's **roles** decide what that person may change.
Anyone signed in can look at everything except other people's chats.

This guide covers the everyday tasks. For the underlying rules (tokens,
permission checks, how background work gets its identity), see the
[API Security Model](/reference/api-security-model/).

## Your first login

On first start Palim creates an admin account:

- The username comes from `AUTH_ADMIN_USER` (default `admin`).
- The password comes from `AUTH_ADMIN_PASSWORD`. `bun run setup` generates
  one, writes it to `.env`, and prints the credentials at the end. If the value
  is empty, Palim generates a password on first start and prints it to the log
  **once**.

Either way, sign in and change the password right away: on the **Users** page,
click the key icon (**Password**) in your own row.

Both settings only matter on that first start. Changing them later has no
effect; manage accounts from the **Users** page instead.

You stay signed in as long as you use Palim. After 7 days without any
activity you have to sign in again. Change this period with
`AUTH_SESSION_TTL_MS` (in milliseconds).

The menu under your name, top right, signs you out and sets the language
of the interface for your account. **Browser default** follows the
language of your browser.

## What everyone can see

Palim is a tool for people who work together on the same machine, so
**reading is open**. Every signed-in user can see workflows and their runs,
jobs and their logs, schedules, file watchers, webhooks, extensions, models,
variables, and secret names (never secret values).

Two things stay private:

- **Chats** belong to the person who started them. Their conversations and
  the jobs that answer them are hidden from everyone else, including admins:
  the **Jobs** page lists only your own chat jobs, next to everyone's
  workflow and agent jobs.
- **Users and roles** are visible only to people allowed to manage them.
  People who may edit workflows (`workflows:manage`), and the agent when it
  works for them, also see names and roles, so they can choose who gets a task.

Roles only control what someone may **change**. Palim hides the actions your
roles do not allow, shows switches and settings you may not change as
disabled, and names the missing permissions at the top of the page.
**Details** still opens the full configuration of a webhook, file watcher, MCP
server or connection. An
administrator can grant them with a [role](#roles).

## The Users page

The **Users** entry appears in the sidebar for people who can manage users
(the `admin` role, or a custom role with `users:manage`). The page has two
tabs: **Users** and **Roles**.

![The Users tab: the admin, two people with the roles user and editor, the system account, and a disabled account](../../../assets/screenshots/users.png)

Each row shows the person's roles and interface language. The icons on the
right edit the account, set a new password, and disable or enable it. A
lock with a reason stands where an action is not allowed, such as
disabling your own account. The filter above the list searches by name.

### Adding a user

Click **Add User** and fill in:

- **Username**: what they sign in with (up to 64 characters, must be unique).
  It can't be changed later.
- **Display name** (optional): shown alongside the username.
- **Language**: the interface language for them, or **Browser default**.
  They can change it themselves in the menu under their name.
- **E-mail** (optional, with the [portal](/guide/portal/) switched on): where
  [notifications about tasks](/guide/portal/#notifying-people-about-their-tasks)
  go. Only administrators can change it.
- **Password**: at least 8 characters, typed twice. **Generate** creates
  one; copy it right away, it is not shown again after saving. Pass it on
  to the person yourself; Palim doesn't send invitations.
- **Roles**: one or more. A user without any role can sign in and look
  around but can't change anything. The list marks such users with
  _no roles_.

The form also asks for the **Account type**: an **Operator** uses this web
interface within the limits of their roles; a **Portal account** only uses the
[portal](/guide/portal/) to answer the tasks assigned to them and can't open
this interface. A portal account can only hold roles with portal permissions
(`hitl:respond`, `hitl:manage`, `portal:start`), such as the built-in
`portal-user`.

### Editing a user

Click a username, or the pencil, to change their display name, language,
or roles. Role changes apply to their very next action; they don't need to
sign in again.

### Resetting a password

Click the key icon (**Password**) to set a new password for someone. Their
existing sign-ins stay active. To also sign them out, disable and re-enable
the account.

There is no separate "change my password" screen yet. People who manage
users can reset their own password the same way; everyone else asks them.

### Disabling a user

Click the disable icon (**Disable**) and confirm to lock someone out. This
signs them out everywhere at once. The list marks the account _disabled_. Their chats, schedules and other data stay in place, and
**Enable** brings the account back.

While an account is disabled, that person's queued chat and agent jobs are
refused. Workflows are not affected: runs they started continue, and their
schedules, file watchers and webhooks keep working.

### Deleting a user

Open the user with the pencil and click **Delete** at the bottom of the
form, then confirm. This removes the account and **all of
their chat sessions**. It can't be undone.

Schedules, file watchers, webhooks and workflows they created stay and keep
working. Palim refuses to delete an account that an extension acts as, for
example the one chosen as **Run as user** for the MCP server.

If you only want to lock someone out for now, disable them instead.

## Roles

A role is a named set of permissions. A person's permissions are everything
granted by all of their roles together.

### Built-in roles

| Role          | What it allows                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admin`       | Everything, including managing users and roles.                                                                                                                                                            |
| `user`        | Chat, start and cancel workflow runs, manage jobs and triggers, write Data Tables, and answer assigned human tasks. It cannot edit workflow definitions, secrets, variables, models, extensions, or users. |
| `portal-user` | Portal-only account role that can answer assigned human tasks.                                                                                                                                             |
| `system`      | Reserved for Palim's own background work. It cannot be assigned to anyone.                                                                                                                                 |
| `system:workflows` | Reserved for the steps of workflows. It cannot be assigned to anyone. |

![The Roles tab: the built-in roles admin, portal-user, system, and user, and a custom role editor, with their permissions and how many people hold them](../../../assets/screenshots/roles.png)

You can open a built-in role to see what it includes, but you can't change or
delete it. Palim resets their permissions on every start.

The Users list also shows two built-in accounts: `system`, for background
work that no person started, and `system:workflows`, which carries out the
steps of all workflows. Nobody can sign in as them, and they can't be edited.

### Permissions

| Permission         | Lets someone                                                   |
| ------------------ | -------------------------------------------------------------- |
| `chat:write`       | Start chats and send messages; stop replies in, clear or delete their own chats |
| `workflows:write`  | Start approved workflows; cancel, signal or delete runs        |
| `workflows:manage` | Create, edit, test, approve and delete workflows               |
| `jobs:write`       | Cancel, retry and clean up jobs                                |
| `triggers:write`   | Create, edit and delete schedules, file watchers and webhooks  |
| `secrets:write`    | Add, change and remove secrets                                 |
| `variables:write`  | Add, change and remove variables                               |
| `models:write`     | Change the selected model                                      |
| `extensions:write` | Enable, disable and configure extensions                       |
| `datatables:write` | Create, edit, import and delete Data Tables and rows           |
| `users:manage`     | Manage users, roles and role permissions                       |
| `hitl:respond`     | See and answer assigned human tasks                            |
| `hitl:manage`      | See, answer, cancel and reassign all human tasks               |
| `portal:start`     | Start workflows offered through the portal                     |

:::caution[Grant `workflows:manage` with care]
An approved workflow does what its steps say, for everyone who starts it.
Whoever can approve decides what runs for all, including with the secrets and
connections granted to that workflow. Treat `workflows:manage` as an
admin-level permission.
:::

`triggers:write` lets someone edit **any** schedule, file watcher or webhook,
not only their own.

### Who may do what with workflows

Three rules cover all cases:

1. **Whoever has `workflows:manage` approves and tests workflows.** The agent in
   the chat may test for such a person, but never approves.
2. **An approved workflow may do exactly what its steps say**, no matter who or
   what starts it: a person, a schedule, a webhook or someone in the portal.
   There is no account to choose.
3. **In the chat, your own permissions apply.**

| You want to…                         | You need                                      |
| ------------------------------------ | --------------------------------------------- |
| Start an approved workflow           | `workflows:write`                             |
| Start it from the portal             | `portal:start`                                |
| Create, change, test or approve one  | `workflows:manage`                            |
| Set up a schedule, watcher or webhook | `triggers:write`                             |
| See a run's results                  | To have started the run, or the `admin` role  |

Nobody in particular starts an automatic run or a run from the portal, so only
admins see its results.

### Custom roles

On the **Roles** tab, click **Add Role** to define your own mix of
permissions, for example a "viewer" role with no permissions, or an
"operator" role that may also manage variables.

- The name uses lowercase letters, digits, `-` and `_`, starts with a letter,
  and can't be changed later.
- Pick permissions in the grid; a click on a resource name, such as
  **workflows**, toggles its whole row. You can change them and the description at
  any time; people holding the role are updated immediately.
- A role can only be deleted once nobody holds it. The Users column shows
  how many people have it.

## Safety rules

Palim won't let you lock everyone out of user management:

- There must always be at least one enabled user with the `admin` role.
- You can't disable or delete your own account, or remove your own `admin`
  role. Another admin has to do that.

The page shows a lock and the reason next to actions that would break these
rules.

### Lost admin access

If nobody can sign in as an admin any more (for example after a forgotten
password), run this on the machine hosting Palim:

```bash
bun run reset-admin            # or: bun run reset-admin <username>
```

It re-enables the account (creating it if it's missing), makes it an operator
account, gives it the `admin`
role, prints a new password once, and signs out all of the account's existing
sessions. Without a username it uses `AUTH_ADMIN_USER`.

When running in a container, see [Docker / Podman](/reference/docker/#users-and-first-login).
