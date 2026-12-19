---
title: Webhooks
description: Authenticated HTTP endpoints that let external services start workflows and get their answer.
---

The Webhooks extension exposes authenticated HTTP endpoints that external services (GitHub, Stripe, CRMs, CI systems, etc.) can POST to. A call starts the workflows that name the webhook as their trigger, and a workflow can answer the call.

This is a core extension and cannot be disabled.

## How It Works

1. Webhook registrations are persisted in SQLite and loaded on startup
2. External services send POST requests to the receiver URL
3. The payload is authenticated (HMAC-SHA256, bearer token, or none in dev mode)
4. Every active workflow whose trigger names the webhook starts with the parsed payload
5. The caller gets a `202` right away, or the answer of a workflow that has a [Webhook Response step](#answering-the-caller)

Extensions can also react to each call through the `webhook:received` event.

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
| `202`  | Accepted                                                          |
| `401`  | Signature or token missing or wrong                               |
| `403`  | The webhook is disabled, or uses `none` outside development mode  |
| `404`  | No webhook with this slug                                         |
| `413`  | The body is larger than the **Max Payload Size** setting          |
| `429`  | Too many refused calls from this IP address                       |

Accepted calls are not limited. Only refused ones count, see
[Request rate limits](/reference/api-security-model/#request-rate-limits).

If a workflow answers the call, the answer replaces the `202`: see
[Answering the caller](#answering-the-caller).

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

### GET /ext/webhooks/status/:token

The state of a call that a workflow had not answered in time. Needs no login:
the random token in the address is the access. See
[When the answer takes too long](#when-the-answer-takes-too-long).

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

## Answering the Caller

Add a [Webhook Response step](/reference/step-types/webhook-response/) to send
a result back to the caller. While the workflow has such a step, the call waits
for it:

```json5
{
  "trigger": { "type": "webhook", "ref": "check-order" },
  "steps": {
    "check": { "type": "http-request", "url": "https://shop.example/orders/{{trigger.payload.id}}", "method": "GET", "responseFormat": "json" },
    "reply": { "type": "webhook-response", "body": "{{steps.check.result.body}}" },
    "log": { "type": "http-request", "url": "https://log.example/orders", "body": "{{steps.check.result.body}}" }
  },
  "edges": [
    { "from": "check", "to": "reply" },
    { "from": "reply", "to": "log" }
  ]
}
```

The caller gets the answer as soon as `reply` runs; `log` runs afterwards.

| What happens                                     | The caller gets                                            |
| ------------------------------------------------ | ---------------------------------------------------------- |
| A Webhook Response step runs                     | Its status, headers and body                               |
| The **Response Timeout** ends first              | `202` with `status: "running"`, `runId` and `statusUrl`    |
| The run fails first                              | `500` without the reason; look at the run for it           |
| The run ends without reaching the step           | `200` with a message that says so                          |

- If several Webhook Response steps run, the first one answers. Use one per
  branch of an If or Case step to answer differently.
- If several workflows on one webhook have such a step, the caller gets the
  first answer. The editor warns about this; let only one workflow answer.
- The editor also warns when the workflow has no webhook trigger, and when a
  step that waits for a signal or a person comes before the answer.
- The step's `Content-Type` is `application/json` if the body is valid JSON and
  `text/plain` otherwise, unless the step sets the header. Palim sends every
  answer with `Content-Security-Policy: sandbox`, so a browser does not run
  scripts in it.

### When the answer takes too long

After the **Response Timeout** ([Settings](#settings)) the call returns, and the
workflow keeps running. This happens for example when an agent step has to wait
for a busy model:

```json
{
  "ok": true,
  "status": "running",
  "runId": "0b7c...",
  "statusUrl": "https://palim.example/ext/webhooks/status/3f9a..."
}
```

Request `statusUrl` with `GET` until the answer is there, at the interval in the
`Retry-After` header. While the workflow runs, it returns a `202` with
`"status": "running"`, afterwards exactly what the call would have returned. The
address works until the run is deleted. Anyone who knows it can read the answer,
so treat it like a password. It starts with `WEB_PUBLIC_URL`
([Configuration](/reference/configuration/)), which must be an address the caller
can reach.

If Palim restarts while a call is waiting, the connection breaks and the caller
has no `statusUrl` yet.

A reverse proxy in front of Palim must allow requests as long as the Response
Timeout, otherwise it ends the call first.

## Agent Command

The `webhooks` skill gives the agent a `webhook` command: `webhook list`, `get <slug>`, `create <slug> <name> <authType> <secret>`, `update <slug> <field> <value>`, `delete <slug>` and `test <slug> <jsonPayload>`.
