---
title: ntfy
description: Sends push notifications via ntfy.sh (or a self-hosted ntfy server), exposed as a workflow step type.
---

The ntfy extension sends push notifications via [ntfy.sh](https://ntfy.sh) (or a self-hosted ntfy server) from your workflows. It registers a deterministic `notify-ntfy` workflow step type that publishes a notification to a topic by POSTing to the [ntfy HTTP API](https://docs.ntfy.sh/publish/). It does **not** register an agent tool - notifications are sent through the workflow step only.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "ntfy". External extensions start disabled, so this step is required before the `notify-ntfy` step type appears in the workflow editor.

## Prerequisites

None for public topics on `https://ntfy.sh`. You only need an access token if you publish to a protected topic (a server with access control enabled).

Subscribe to your topic in the ntfy mobile/desktop app or web UI to receive notifications. Topics are created on the fly - there is no sign-up.

## Settings

All settings are configurable in the web UI under **Settings > Extensions > ntfy**.

### ntfy Server URL

Base URL of the ntfy server.

Default: `https://ntfy.sh`

## Environment Variable Override

| Setting         | Environment Variable |
| --------------- | -------------------- |
| ntfy Server URL | `EXT_NTFY_SERVER`    |

## Secrets

Set these in **Settings > Extensions > ntfy > Secrets**. Updating or deleting a secret takes effect immediately without a restart.

| Secret               | Description                                                                  |
| -------------------- | ---------------------------------------------------------------------------- |
| `NTFY_ACCESS_TOKEN`  | Optional access token (Bearer) for publishing to protected topics (optional) |
| `NTFY_DEFAULT_TOPIC` | Default topic used when a step does not specify one (optional)               |

The access token is sent as a Bearer `Authorization` header.

The default topic is stored as a secret rather than a plain setting because a topic name is effectively a shared credential: on an unauthenticated ntfy server, anyone who knows the topic can subscribe to and publish on it. If no default topic is set, every step must provide a `topic`, otherwise the step fails with `No topic provided and no default topic configured.`

## Workflow Step Type: `notify-ntfy`

A deterministic (non-LLM) step that publishes a single notification. Because it calls the ntfy publish path directly, delivery is reliable, incurs no token cost, and is testable. The server URL and access token stay encapsulated in the extension and never appear in workflow files.

### Configuration

| Field      | Type     | Required | Default        | Description                                                                                                          |
| ---------- | -------- | -------- | -------------- | -------------------------------------------------------------------------------------------------------------------- |
| `message`  | string   | Yes      | -              | Notification body. Supports `{{template}}` expressions.                                                              |
| `title`    | string   | No       | -              | Notification title. Supports `{{template}}` expressions.                                                             |
| `topic`    | string   | No       | secret default | Target topic. Supports `{{template}}` expressions. Falls back to the `NTFY_DEFAULT_TOPIC` secret.                    |
| `click`    | string   | No       | -              | URL opened when the notification is tapped (ntfy click action). Supports `{{template}}` expressions.                 |
| `markdown` | boolean  | No       | `true`         | Render the message body as Markdown.                                                                                 |
| `priority` | string   | No       | `3`            | Message priority `"1"` (min) to `"5"` (max).                                                                         |
| `tags`     | string[] | No       | -              | Tags shown with the notification. Known emoji shortcodes render as emoji; any other value shows as a plain text tag. |

### Behavior

- `message`, `title`, `topic`, and `click` support template expressions, so they can pull context from the trigger payload or previous step results (e.g. `{{steps.build-message.result}}`). Template resolution warnings are written to the job log; they do not fail the step.
- If the resolved `message` is empty, the step fails with `notify-ntfy step: resolved message is empty`.
- `click` accepts an `http(s)://` URL (opens the browser or app) or another scheme such as `mailto:`, `geo:`, or `ntfy://` for deep links.
- `markdown` enables Markdown rendering of the body (bold, links, lists, etc.). This is currently honored by the ntfy web app only; other clients display the raw text. See the [ntfy Markdown docs](https://docs.ntfy.sh/publish/#markdown-formatting).
- `priority` is a string in the editor (`"1"`-`"5"`); it is normalized to the numeric ntfy priority at run time. When omitted, the ntfy server default (3) applies.
- The editor's tag input offers autocomplete for common emoji shortcodes (showing the emoji next to each, e.g. `warning`) and also accepts arbitrary custom tags that do not map to an emoji.
- Fields map to ntfy headers: `title` -> `X-Title`, `click` -> `X-Click`, `markdown` -> `X-Markdown`, `priority` -> `X-Priority`, `tags` -> `X-Tags` (comma-separated); the message is the request body.
- Any publish failure fails the step (and, following workflow fail-fast semantics, the run).

### Result

The step returns:

```json
{ "sent": true, "topic": "<the topic delivered to>" }
```

Available to later steps as `{{steps.<slug>.result.topic}}`.

### Keeping topics out of workflow files

A ntfy topic name is effectively a shared credential: on an unauthenticated server, anyone who knows the topic can subscribe to and publish on it. The step's `topic` field is a normal templated string, so any value you type there is stored in plaintext in the workflow definition file (and appears in run logs). To avoid putting a real topic name in a workflow file, use one of these patterns:

- **Rely on the default topic.** Leave `topic` empty and set the `NTFY_DEFAULT_TOPIC` secret. The step falls back to it, and the value stays encrypted in the secret vault.
- **Reference a secret.** Store the topic as a global secret and reference it with `{{secret.KEY}}`, for example `topic: "{{secret.NTFY_ALERT_TOPIC}}"`. The workflow engine resolves `{{secret.*}}` against the encrypted vault at run time (ACL-checked and audit-logged), so only the secret key name, not the topic itself, appears in the workflow file.

A per-step literal topic (or one derived from `{{trigger.payload.*}}`) is still fine when the topic is not sensitive, e.g. a public topic or one on an access-controlled server.

## Example

A workflow step (DAG JSON5) that alerts on a failed check, pulling the message from a previous step and the topic from the trigger payload:

```json5
{
  steps: {
    alert: {
      type: "notify-ntfy",
      title: "Pipeline failed",
      message: "{{steps.build-report.result}}",
      topic: "{{trigger.payload.topic}}",
      click: "{{trigger.payload.runUrl}}",
      priority: "5",
      tags: ["rotating_light", "skull"]
    }
  },
  edges: []
}
```

With a default topic configured, `topic` can be omitted and the notification goes to the configured default.
