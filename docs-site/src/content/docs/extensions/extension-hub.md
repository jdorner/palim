---
title: Extension Hub
description: Install, update, and remove external extensions from git repositories.
---

The Extension Hub installs [external extensions](/developers/extensions/external-extensions/) from git repositories, keeps track of their versions, and tells you when updates are available.

You can:

- register git repositories as **sources** (SSH, HTTPS, or a local path);
- see the extensions each source offers, with their released versions;
- install an extension by version, or from any tag, branch, or commit;
- update (including downgrades) and uninstall what you installed;
- let Palim check the sources periodically for new versions, and start workflows when it finds some.

Installing, updating, and removing extensions and sources needs `extensions:write` (Extension management; administrators have it). Everyone else can see the catalog.

> Extensions run inside the Palim server with full access to it. Only add sources whose code you trust.

## Requirements

- `git` and `tar` on the server. The Docker image includes them; see [Docker](/reference/docker/#extension-hub-git-access) for SSH keys in containers.
- **SSH** sources use the server's SSH keys and `known_hosts`, without prompts. **HTTPS** sources can carry an access token, which is stored encrypted in the secret vault (this needs a configured vault).

## Repository layout

A source is a git repository with one folder per extension:

```text
palim-extensions/
├── imap-fetch/
│   ├── index.ts
│   ├── package.json      # "name": "imap-fetch", "version": "1.3.0"
│   └── ...
└── json-parse/
    ├── index.ts
    └── package.json
```

A folder is offered when it contains an `index.ts` and a `package.json` whose `name` equals the folder name and whose `version` is a semver version. Folders without `index.ts` (docs, tooling) are ignored. Folders with an `index.ts` but a missing or invalid `package.json` are listed as **Not installable**, with the reason as a tooltip.

**Releases** are tags named `<name>@<version>`, for example `imap-fetch@1.3.0`. The tagged commit's `package.json` should carry the same version; the version dialog warns when it doesn't. See [Publishing for the Extension Hub](/developers/extensions/external-extensions/#publishing-for-the-extension-hub).

## In the UI

Adding sources, the catalog and its statuses, installing, updating, and
uninstalling are described in the user guide:
[The Extension Hub](/guide/extensions/#the-extension-hub). Some details
behind them:

- An HTTPS token is stored in the secret vault as the extension secret
  `SOURCE_TOKEN_<source id>`. Clearing it or deleting the source deletes the
  secret, and on startup the hub removes tokens of sources that no longer
  exist. Gitea and Forgejo refuse git over HTTPS when `DISABLE_HTTP_GIT` is
  on (`Interacting with repositories by HTTP protocol is not allowed`); use
  SSH there.
- Prereleases (`2.0.0-rc.1`) count as the latest version only when
  **Include prereleases** is on. With the branch installed, update checks
  report every new commit on it; a pinned commit is never reported as
  outdated.
- An install extracts the extension into `<DATA_DIR>/extensions/<name>`,
  installs its dependencies, and loads it. If it fails to load, the hub
  removes it again and shows the error. Errors in its start-up code show up
  when you enable it, not during the install.
- An update is refused while the installed files were changed locally
  (**Modified**, the lockfile `bun.lock` counts); the version dialog offers
  to replace them. An update keeps the extension enabled or disabled as it
  was, and unloads it briefly (usually about a second).
- **Installed from removed sources**, below the sources, lists installs
  whose source or folder no longer exists; they can still be uninstalled.
- When Palim runs with `bun run dev` (Bun's watch mode), Bun keeps the
  extension's other modules cached, so an update takes full effect only
  after restarting the server. The hub says so after each update, and the
  catalog may show **Version mismatch** until then. `bun run start` and the
  Docker image are not affected.
- The hub fetches all sources every **Update check interval** minutes and
  once shortly after startup. Sources that can't be fetched show up as
  warnings on the extension in the settings.

## Notifications

To be notified of new versions, create a workflow with the trigger type **Extension update** (`extension-update`). When a check (periodic or **Check for updates**) finds updates it hasn't seen before, the hub starts every enabled workflow with this trigger once, with all of them. What happens next is up to the workflow: a Telegram, ntfy, or Gotify message, an e-mail, a ticket.

- No workflow with this trigger means no notification. To pause notifications without deleting the workflows, turn off **Update notifications** in the hub settings; the workflows then show a warning. Updates found while it is off are not reported later.
- An update counts as new per extension, target version (tag or branch), and commit. Each one is reported once; a later release of the same extension is reported again, even when its tag points at the same commit.
- Updates already known at startup (from the local mirrors) are not reported, so a restart doesn't send anything again. Neither are updates that appear because of something you did yourself, such as installing an older version or turning on **Include prereleases**.
- Drafts and disabled workflows don't start. If a workflow can't be started, the server log says why; the check itself isn't affected.
- Runs started by the periodic check have no initiating user, so they are visible to admins. A check you start with **Check for updates** attributes the runs to you.

The workflow receives this trigger payload; the editor knows its fields, so you don't declare an output schema:

```json5
{
  updates: [
    {
      name: "imap-fetch",         // extension
      source: "Palim extensions", // source it was installed from
      installedVersion: "1.2.0",
      installedRef: "imap-fetch@1.2.0",
      latestRef: "imap-fetch@1.3.0",
      latestVersion: "1.3.0",     // null when unknown (branch head with a broken package.json)
      commit: "…",
    },
  ],
  checkedAt: "2026-11-23T10:00:00.000Z",
  hubUrl: "https://palim.example.com/ext-page/extension-hub/hub", // based on WEB_PUBLIC_URL
}
```

Example with the [Telegram](/extensions/telegram/) notify step:

```json5
{
  name: "extension-updates",
  trigger: { type: "extension-update" },
  enabled: true,
  steps: {
    notify: {
      type: "notify-telegram",
      message: 'New extension versions: {{ join(pluck(trigger.payload.updates, "latestRef"), ", ") }}\n{{ trigger.payload.hubUrl }}',
    },
  },
  edges: [],
}
```

## Settings

| Setting                         | Default | Description                                                |
| ------------------------------- | ------- | ---------------------------------------------------------- |
| Include prereleases             | off     | Offer prerelease versions as the latest version            |
| Update check interval (minutes) | 360     | How often sources are fetched; 0 turns periodic checks off |
| Update notifications            | on      | Start workflows with the Extension update trigger          |

## Coexistence with hand-placed extensions

The hub only touches folders it installed; it records them in Palim's database. Anything else in the external extensions directory is left alone (it appears under Settings → Extensions), and the hub refuses to install over it. If that directory is itself a git working copy you develop in, add the folders the hub installs to its `.gitignore`, or develop elsewhere and install through the hub.

## Storage

| Path                                          | Content                                                                                   |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `<DATA_DIR>/extension-hub/repos/`             | Local mirrors of the sources (bare git clones)                                            |
| `<DATA_DIR>/extension-hub/backup/`            | The old version of an extension while an update is loading (restored if the update fails) |
| `<DATA_DIR>/extension-hub/staging/`, `trash/` | Temporary folders during installs and removals                                            |
| `<DATA_DIR>/extensions/<name>/`               | Installed extensions, with a `.palim-source.json` note of their origin                    |
