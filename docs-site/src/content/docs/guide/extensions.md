---
title: Extensions and the Extension Hub
description: Switch extensions on and off, configure them, and install more from git repositories with the Extension Hub.
---

Much of what Palim can do comes from extensions: the triggers, the step
types, the agent's commands, and pages such as Data Tables. Extensions
come in three kinds; the **Source** column under **Settings → Extensions**
shows which one:

| Source       | What it is                                                                                  |
| ------------ | ------------------------------------------------------------------------------------------- |
| **core**     | Part of Palim, always on: workflows, triggers, the basic step types                         |
| **builtin**  | Comes with Palim, off until you switch it on                                                |
| **external** | Installed later, with the [Extension Hub](#the-extension-hub) or by hand; also off at first |

Switching extensions on and off, changing their settings, and using the
Extension Hub need the permission `extensions:write`, which only admins
have by default. Everyone can see the list and the hub's catalog.

## Settings → Extensions

![The Extensions tab: every extension with version, source, description, stats, and its switch](../../../assets/screenshots/settings-extensions.png)

- The switch on the right turns an extension on or off. It takes effect at
  once: a switched-on extension adds its pages, step types, and agent
  commands; switching one off may affect jobs that are running. Core
  extensions have no switch.
- **Stats** counts what an extension adds: agent skills, API routes, job
  queues.
- The gear icon, or a click on the name, opens the extension's settings
  below its row. Some extensions also ask for secrets there, such as the
  Telegram bot token; those need the permission `secrets:write` and the
  [secret vault](/guide/connections-secrets-variables/#secrets).
- A warning icon next to the name means the extension runs but needs
  attention, such as a missing setting; an error icon means it failed to
  start. Hover over it for the message.
- A _Deprecated_ badge means the extension will be replaced or removed. It
  still works; hover over the badge, or open its settings, to see what to
  use instead.

### The extensions that come with Palim

| Extension                                     | Adds                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------- |
| [Converter](/extensions/converter/)           | Turns PDFs and images into Markdown with the vision model              |
| [Data Tables](/guide/data-tables/)            | Typed tables for workflows and the agent, with import and export       |
| [Error Analyzer](/extensions/error-analyzer/) | Deprecated: looks into failed jobs and writes a report on the cause    |
| [Error Workflow](/extensions/error-workflow/) | Starts a workflow of your choice for every failure                     |
| [Extension Hub](#the-extension-hub)           | Installs and updates extensions from git repositories                  |
| [MCP](/extensions/mcp/)                       | Connects MCP servers, whose tools the agent can then use               |
| [MCP Server](/extensions/mcp-server/)         | Lets MCP clients such as Claude Code start and follow your workflows   |
| [email](/extensions/email/)                   | E-mails to people about the tasks assigned to them                     |
| [ntfy](/extensions/ntfy/)                     | A workflow step that sends push notifications                          |
| [Steering](/extensions/steering/)             | Your own instructions, added to every agent run                        |
| [Telegram](/extensions/telegram/)             | A Telegram bot that talks to the agent, and a step that sends messages |
| [Web Fetch](/extensions/web-fetch/)           | Lets the agent read web pages and call web APIs                        |
| [Wiki](/extensions/wiki/)                     | A knowledge base the agent can search and read                         |

## The Extension Hub

The Extension Hub installs extensions from git repositories, keeps track of
their versions, and tells you about updates. Switch on **extension-hub**
under **Settings → Extensions**; the **Extension Hub** page then appears in
the sidebar. Its badge counts the available updates.

:::caution
Extensions run inside the Palim server, with full access to it and to your
data. Only add sources whose code you trust.
:::

### Add a source

A source is a git repository with one folder per extension. On the
**Sources** tab, **Add Source** asks for:

| Field              | Meaning                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------ |
| Name               | Display name                                                                               |
| Repository URL     | SSH (`git@host:path`, `ssh://…`), HTTPS, or a folder on the server                         |
| Branch             | Branch offered for installs without a release; empty means the repository's default branch |
| HTTPS access token | Only for private HTTPS repositories; stored encrypted                                      |

SSH sources use the server's SSH keys. Saving fetches the repository and
lists its extensions. A source that cannot be fetched is saved anyway,
with the error, so you can correct the address or the token. **Fetch**
fetches a source again. A source can only be deleted when nothing installed
from it is left.

### Install and update

The **Catalog** tab lists the extensions of each source:

![The Extension Hub catalog: ticket-tools 1.0.0 installed with an update to 1.1.0, weather 2.1.0 not installed](../../../assets/screenshots/hub-catalog.png)

- **Installed** and **Latest** show versions. A version is a release, a
  tag such as `weather@2.1.0` in the repository. An extension without
  releases shows the head of the branch.
- **Install** opens the version dialog: pick a release, the branch, or
  **Other tag, branch, or commit**. A release or a branch is checked for
  updates later; a commit stays as it is.
- An installed extension starts switched off, like every new one. Turn it
  on with the switch in its row.
- **Update** installs the newer version. The tag icon (**Version…**)
  switches to any other version, also an older one. If the new version of a
  switched-on extension fails to start, the hub restores the previous one.
- The trash icon uninstalls the extension. Its settings and secrets are
  kept for a later reinstall.
- A _Deprecated_ badge next to the name says that the extension's author
  no longer recommends it; its tooltip says what to use instead.

The **Status** column says what needs attention:

| Status             | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| Update: …          | A newer version is available                                                     |
| Active             | Installed and running                                                            |
| Disabled           | Installed, but switched off                                                      |
| Not loaded / Error | Installed, but it failed to load or start; the tooltip and server log say why    |
| Modified           | Its files were changed after installing; an update would discard the changes     |
| Version mismatch   | The extension reports a different version than its `package.json`                |
| Local folder       | An extension of this name was put on the server by hand; the hub leaves it alone |

### Update checks

The hub looks for new versions every six hours and shortly after Palim
starts; **Check for updates** looks right away. Updates are never installed
by themselves.

To be told about new versions, build a workflow with the trigger
**Extension update**, e.g. "When there are extension updates, send me a
Telegram message with their names." See
[Notifications](/extensions/extension-hub/#notifications) for what the
trigger passes to the workflow, and [Settings](/extensions/extension-hub/#settings)
for the check interval and prereleases.

## Reference

- [Extension Hub](/extensions/extension-hub/): repository layout,
  requirements, notifications, settings, and storage
- [External extensions](/developers/extensions/external-extensions/):
  writing your own extension and publishing it for the hub
