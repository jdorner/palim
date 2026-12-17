---
title: Webhooks
description: Authenticated HTTP endpoints that let external services trigger the agent via domain events.
---

The Webhooks extension exposes authenticated HTTP endpoints that external services (GitHub, Stripe, CRMs, CI systems, etc.) can POST to. Incoming payloads emit domain events for downstream consumers like the workflows extension.

This is a core extension and cannot be disabled.

## How It Works

1. Webhook registrations are persisted in SQLite and loaded on startup
2. External services send POST requests to the receiver URL
3. The payload is authenticated (HMAC-SHA256, bearer token, or none in dev mode)
4. A `webhook:received` event is emitted with the parsed payload
5. Downstream consumers (e.g. workflows) react to the event

## Web UI

The extension registers a **Webhooks** page in the sidebar where you can create, edit, enable/disable, and delete webhooks.

## Settings

<!-- generated:settings webhooks -->

## Receiver URL

Each webhook is accessible at:

```text
POST /ext/webhooks/receive/:slug
```

Provide this URL to the external service that should trigger events.

The body is parsed as JSON; a body that isn't JSON is passed on as plain text.
The receiver answers:

| Status | When                                                              |
| ------ | ----------------------------------------------------------------- |
| `202`  | Accepted; the `webhook:received` event was emitted                |
| `401`  | Signature or token missing or wrong                               |
| `403`  | The webhook is disabled, or uses `none` outside development mode  |
| `404`  | No webhook with this slug                                         |
| `413`  | The body is larger than the **Max Payload Size** setting          |

## Authentication Types

| Type          | Description                               | Header                          |
| ------------- | ----------------------------------------- | ------------------------------- |
| `hmac-sha256` | GitHub-style HMAC-SHA256 of the raw body, as `sha256=<hex>` or bare hex | `X-Hub-Signature-256` (default) |
| `bearer`      | Token comparison; a leading `Bearer ` is ignored | `Authorization` (default)       |
| `none`        | No authentication (development mode only) | -                               |

For `hmac-sha256` and `bearer`, a secret (minimum 8 characters) must be provided at creation time.

In non-development environments (`NODE_ENV` is not `development`), `authType: "none"` is rejected for security.

## Configuration

Each webhook registration has:

| Field        | Description                                                      |
| ------------ | ---------------------------------------------------------------- |
| `slug`       | Unique identifier (used in the receiver URL and as trigger ref)  |
| `name`       | Human-readable label                                             |
| `authType`   | Authentication method: `hmac-sha256`, `bearer`, or `none`        |
| `secret`     | Shared secret for authentication (not returned in API responses) |
| `headerName` | HTTP header containing the auth value (auto-set by default)      |
| `enabled`    | Toggle the webhook on/off                                        |

## HTTP API

### GET /ext/webhooks/

List all webhook registrations (secrets are stripped).

### POST /ext/webhooks/

Create a new webhook.

### GET /ext/webhooks/:slug

Get a single webhook's details.

### PUT /ext/webhooks/:slug

Update an existing webhook.

### DELETE /ext/webhooks/:slug

Delete a webhook.

### POST /ext/webhooks/receive/:slug

The receiver endpoint that external services POST to.

## Card in Chat

In chat, the agent can show a webhook as a card (`present webhook <slug>`). An existing webhook shows its receive URL with a copy action, its authentication and the header the sender signs in; a disabled webhook can be enabled. For a webhook that does not exist yet, the agent passes a proposal (`--data '{"name":"GitHub pushes","authType":"hmac-sha256"}'`) but never the secret: you type the secret in the card or click **Generate**, copy it into the sender, and create the webhook. The secret never goes through the chat, and the proposal cannot use auth type `none`.

## Using with Workflows

To trigger a workflow from a webhook, set the workflow's trigger to:

```json5
{
  "trigger": {
    "type": "webhook",
    "ref": "my-webhook-slug"
  }
}
```

The workflow receives the webhook payload as its trigger payload, accessible via the `{{trigger.payload}}` template variable. The run acts with the authority of the webhook's owner: the user who created or last edited it.

## Agent Command

The `webhooks` skill gives the agent a `webhook` command: `webhook list`, `get <slug>`, `create <slug> <name> <authType> <secret>`, `update <slug> <field> <value>`, `delete <slug>` and `test <slug> <jsonPayload>`.
