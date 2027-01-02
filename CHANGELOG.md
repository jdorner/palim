# Changelog

Notable changes in each Palim release. The versions follow [Semantic Versioning](https://semver.org/). While the version starts with `0.`, a new minor version (`0.2` to `0.3`) can contain changes that need your attention; they are listed under **Before you update**.

How to update: [Updating Palim](https://jdorner.github.io/palim/reference/updating/).

## [Unreleased]

### Changed

- Pages no longer offer actions your roles do not allow. They name the missing permissions instead, and show switches and settings you may not change as disabled.
- The key field of secrets and variables formats the key while you type: letters become upper case, spaces and hyphens become `_`, and other characters that are not allowed are ignored.
- A mail account connection can have only an outgoing server. Before, the incoming server was required. The form adds the incoming and the outgoing server with a button each; existing connections work as before.
- The workflow validation warns about a step that follows a step inside a loop but does not lead to the aggregator. Such a step runs at most once, not for every item.

### Fixed

- Users who may chat but not manage jobs (`chat:write` without `jobs:write`) can now stop a running reply. Before, the agent kept working.
- A workflow loop stopped without an error when a branch for one item ended before the aggregator, for example at an `if` without an `else` edge. The remaining items and all steps after the loop were skipped. Such an item now ends its own pass only, and the loop goes on.
- A workflow run with a loop over an empty list never ended when a step inside the loop also led to a step outside it. It also did not wait for parallel steps leading into the loop, so their results could be lost.
- A workflow run failed with "cannot read iterator state" when a loop was on a branch not taken and another step led to its aggregator or into the loop.
- Deleting all completed or failed jobs, running a schedule by hand, and switching a file watcher or webhook on or off now show an error when they fail.
- The template function `round` returned `NaN` for numbers very close to zero, such as `0.1 + 0.2 - 0.3`, and for numbers from `1e21`.

## [0.2.0] - 2027-01-01

The first tagged release. Earlier installations all call themselves 0.1.0, whatever their commit.

### What Palim does in this release

- **Chat agent** that works in a sandbox with access to one folder, using a local model or any OpenAI-compatible endpoint.
- **Workflows** with parallel steps, conditions, loops and triggers, built in the visual editor or by the agent. Only versions a person approved start automatically, and earlier versions can be restored.
- **Human tasks and the portal**, where people without access to the operator UI answer tasks, fill in forms and start workflows.
- **Extensions** for schedules, webhooks, file watching, data tables, Telegram, MCP, e-mail and more. The Extension Hub installs others from git repositories.
- **Connections and an encrypted vault** for the access data of other services.
- **User accounts** with roles and permissions.
- **Backup and restore** of an installation with one command each.
- **Container images** at `ghcr.io/jdorner/palim`.

### Before you update

These points concern installations from before this release:

- **Workflows need approval.** Workflows that started automatically so far are approved once during the update and keep running. Later changes to a workflow file wait until someone approves them on the workflow page.
- **`workflows:manage` is an admin-level permission.** Steps of an approved workflow now act as a built-in account, not as the person who started it. Check which roles have the permission.
- **The portal is part of every installation.** `HITL_ENABLED` has no effect any more; remove it from `.env`. Only accounts with the matching permissions can use the portal.
- **Internal addresses need a setting.** MCP servers and connections reach addresses in your own network only with **Allow internal network** on. Existing entries with an internal address get it automatically. If the name could not be resolved at that moment, the log has a warning, and you have to switch it on yourself.
- **The container image is based on Alpine** instead of Debian and about half the size. Its shell is `sh`, not `bash`, and native npm packages of external extensions must support Alpine (musl).
- **`AUTH_SESSION_TTL_MS` counts from the last use.** Using Palim extends a login; before, it ended a fixed time after signing in.

[Unreleased]: https://github.com/jdorner/palim/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/jdorner/palim/releases/tag/v0.2.0
