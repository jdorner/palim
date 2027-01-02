---
title: Connections, Secrets, and Variables
description: Store access data for outside services, keep credentials out of workflows, and reuse plain settings.
---

Workflows often need values from outside the workflow itself: the token of
an API, the password of a mailbox, a folder name. Palim keeps three kinds of
them:

| Kind                       | For                                                                     | Stored              | Used as                              |
| -------------------------- | ----------------------------------------------------------------------- | ------------------- | ------------------------------------ |
| [Connection](#connections) | Access to an outside service: an HTTP API, a mailbox, an OAuth2 account | Encrypted (secrets) | By name in a step's connection field |
| [Secret](#secrets)         | A single credential that is not tied to a service setup                 | Encrypted           | `{{secret.KEY}}` in a template       |
| [Variable](#variables)     | A plain, non-sensitive setting used in several places                   | Plain text          | `{{var.KEY}}` in a template          |

For an API or a mailbox, use a connection: the step gets the access data,
but the model never sees it. A secret written into an agent step's prompt
is part of that prompt, so the model reads it.

Everyone can see connections, secrets (without their values), and
variables. Changing connections and secrets needs the permission
`secrets:write`, changing variables `variables:write`; both are part of the
built-in `admin` role. See [Users and Roles](/guide/users-and-roles/).

## Connections

**Connections** in the sidebar lists every connection with its type, its
status, and when it was last tested:

![The Connections page: three connections, two HTTP APIs and a mail account, all untested](../../../assets/screenshots/connections.png)

### Add a connection

1. Click **Add Connection**.
2. Enter a **Name**: lowercase letters, digits, and dashes, starting with a
   letter, e.g. `github-api`. Workflows refer to the connection by this
   name, so it cannot be changed later.
3. Pick the **Type**. Palim brings these:
   - **HTTP API**: a web API at a base URL, with a bearer token, a user name
     and password, an API key, or no sign-in.
   - **Mail account**: a mailbox over IMAP or POP3, an SMTP server for
     sending, or both. Add the ones you need with **Add Incoming Mail** and
     **Add Outgoing Mail**.
   - **Google**, **Microsoft**, **GitHub**, and **OAuth2** for any other
     provider: an account you sign in to once (see
     [OAuth2 accounts](#oauth2-accounts)).

   Extensions can add more types, e.g. the [MCP extension](/extensions/mcp/)
   for remote MCP servers.

4. Pick the **Sign-in method** and fill in the fields it shows. Secret
   fields such as a token or a password are password inputs.
5. Under **Who may use it**, add who may use the access data, usually the
   workflow: `workflow:daily-report`. The field suggests patterns, see
   [Who may use it](#who-may-use-it).
6. Click **Add**.

Secret values are stored encrypted and never shown again. When you edit a
connection, a secret field left empty keeps its stored value.

### Test and status

The pulse icon in the row tests the connection: an HTTP API gets a request
to its base URL, a mail account signs in to its servers. The result becomes
the status:

| Status                 | Meaning                                                                       |
| ---------------------- | ----------------------------------------------------------------------------- |
| **Untested**           | Never tested, or changed since the last test                                  |
| **OK**                 | The last test or sign-in worked                                               |
| **Error**              | The last test failed; the error is shown under the name                       |
| **Sign-in needed**     | An OAuth2 account that is not signed in, or whose sign-in was revoked         |
| **Permission missing** | Signed in, but the provider did not grant every scope the connection asks for |

The pencil opens the form again. Below the fields, **Used by** lists the
workflow steps (and extension features, such as MCP servers) that use the
connection. Deleting a connection removes its stored secrets too; whatever
uses it then fails.

### OAuth2 accounts

Google, Microsoft, GitHub, and OAuth2 connections sign in at the provider
instead of storing a password. You first register an app with the provider
and enter its client ID (and client secret, if it has one) in the form. Then
you sign in:

- **In the browser**: the form shows a **redirect address**; register it with
  the provider's app. After saving, the sign-in icon opens the provider's
  page in a new tab, which sends you back to Palim.
- **With a code**: Palim shows a short code that you enter at the provider's
  page, on any device. No redirect address needed.
- **App only**: the app signs in as itself with its client secret. There is
  no sign-in step.

Palim keeps the tokens and renews them by itself. When the provider grants
fewer permissions than the connection asks for, the row lists the missing
ones and offers **Extend permission**, which signs in again for them.
Google and Microsoft accounts can also read and send mail when their scopes
allow it. See [OAuth2](/reference/connections/#oauth2) for the providers'
details.

### Use a connection in a workflow

Steps that call a service have a connection field, e.g. the `connection`
of [HTTP Request](/reference/step-types/http-request/). In the
[workflow editor](/guide/workflow-editor/) it is a dropdown of the
connections that fit the step. The step's URL is then a path relative to
the connection's base URL, and the step sends the access data along.

When the connection does not allow the workflow, the editor shows a
warning with **Allow access**. After a confirmation it adds
`workflow:<name>` to the connection's **Who may use it**.

The agent in the chat can call an HTTP API through a connection too, with
the [Web Fetch extension](/extensions/web-fetch/#apis-with-a-connection),
when the connection allows `agent:sandbox`. The host adds the access data,
so the agent never sees the token.

### Set up a connection from the chat

When you build a workflow in the chat and it needs a connection, the agent
shows a card with the connection form, prefilled with what it knows: type,
base URL, and the workflow under **Who may use it**. You type the token or
password into the card and click **Create**. The agent cannot fill in
secret values, so they never go into the chat. For an existing connection
the card shows its status and offers **Allow** when the workflow is not
allowed yet.

## Secrets

The **Secrets** tab under **Settings** holds global secrets: single values
such as a webhook URL with a token in it, or the key of a service that has no
connection type.

![The Secrets tab: two secrets with their consumer patterns and descriptions, no values](../../../assets/screenshots/settings-secrets.png)

**Add Secret** asks for:

- **Key**: `UPPER_SNAKE_CASE`, starting with a letter, up to 64 characters,
  e.g. `SLACK_WEBHOOK_URL`. The field formats the key while you type:
  `slack webhook-url` becomes `SLACK_WEBHOOK_URL`, and characters that are not
  allowed are ignored.
- **Value**: never shown again after saving. When editing, leave it empty to
  keep the stored value.
- **Description** (optional).
- **Who may use it**: consumer patterns, `workflow:*` by default.

A workflow reads a secret with `{{secret.KEY}}`. If the secret does not allow
that workflow, the reference resolves to an empty text and the run log gets
a warning. Every read is logged. Conditions, loops, waits, and human tasks
cannot use secrets, because their values are visible in the run or the task.

When the agent needs a secret for a workflow, it shows a secret card in the
chat. The card says whether the secret is set, but never shows its value.
You type the value into the card, and you can allow the workflow there.

Extensions declare their own secrets, such as a bot token. You enter those
under **Settings → Extensions**, behind the gear icon of the extension.

:::caution
The vault needs an encryption key, `SECRETS_MASTER_KEY`, which the setup
wizard creates. Without it, connections with secret fields and secrets
cannot be saved; the Connections page shows a notice. Variables still work.
See [Enabling the vault](/reference/secrets/#enabling-the-vault).
:::

## Who may use it

Connections and secrets each carry a list of **consumer patterns**: who may
read the access data. The field suggests the common ones:

| Pattern                 | Allows                                                                |
| ----------------------- | --------------------------------------------------------------------- |
| `workflow:daily-report` | Only the workflow `daily-report`                                      |
| `workflow:*`            | Every workflow                                                        |
| `agent:sandbox`         | The agent in the chat, through `curl --connection` (connections only) |
| `ext:telegram`          | The extension `telegram`                                              |
| `*`                     | Everyone                                                              |

Prefer the narrowest pattern that works. A pattern that names no existing
workflow or extension, such as a typo, is marked under the field. A
connection without any pattern can only be tested.

## Variables

The **Variables** tab under **Settings** holds plain values that several
workflows share, such as a folder, an address, or a time zone:

![The Variables tab: three variables with their values and descriptions](../../../assets/screenshots/settings-variables.png)

**Add Variable** asks for a **Key** (`UPPER_SNAKE_CASE`, as for secrets), a
**Value**, and an optional **Description**. The key cannot be changed later;
to rename a variable, delete it and add it again.

A workflow reads a variable with `{{var.KEY}}`, e.g.
`{{var.OUTBOX_DIR}}/report.md`. The value is always text: to calculate with
a number, convert it first, `{{ num(var.LIMIT) + 1 }}`.

Before deleting a variable, Palim checks whether a workflow still uses it,
names those workflows, and asks you to confirm.

:::caution
Variables are stored and shown in plain text, and every workflow can read
them. Never put a token, password, or API key into a variable.
:::

## Where configuration lives

- **Environment variables** (`.env`) hold the startup configuration: the
  model endpoint, the working directory, the vault key. Palim reads them at
  start; see [Configuration](/reference/configuration/).
- **Connections and secrets** are managed in the UI while Palim runs, and
  stored encrypted in Palim's database.
- **Variables** are managed in the UI too, and stored in plain text.

The model is chosen under **Settings → Models**, see
[Choosing the model](/guide/chat/#choosing-the-model).

## Reference

- [Connections](/reference/connections/): types, sign-in methods, OAuth2,
  storage, and the API
- [Secrets Management](/reference/secrets/): encryption, access control,
  audit log, and the API
- [Workflow Definitions](/reference/workflows/definitions/#references):
  `{{secret.KEY}}`, `{{var.KEY}}`, and the other template references
