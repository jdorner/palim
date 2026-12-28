---
title: Telegram
description: Integrates a Telegram bot that turns messages into agent jobs with persistent per-chat context.
---

The Telegram extension integrates a Telegram bot that receives messages, queues them as agent jobs, and sends back responses. Conversations are persisted per-chat so the agent retains multi-turn context.

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "telegram".

## Prerequisites

A Telegram bot token is required. Create one via [@BotFather](https://t.me/BotFather) and store it in the extension's secrets (Settings > Extensions > Telegram > Secrets).

| Secret               | Description                         |
| -------------------- | ----------------------------------- |
| `TELEGRAM_BOT_TOKEN` | Bot token from BotFather (required) |

The extension will not start without this secret set.

## Who Can Talk to the Bot

Anyone who knows a bot's username can message it, and every accepted message starts an agent with write access to the work directory, web access and skills. The bot therefore only answers chats you allow:

- the chats in **Allowed chat IDs**, and
- the **Default Telegram chat ID**.

With neither set, the bot ignores every message. Messages from other chats are dropped without a reply, and the extension log shows the chat ID once (`Ignoring messages from chat <id> …`). To allow yourself, message the bot, copy the ID from the log, and add it to **Allowed chat IDs**.

A private chat's ID is your user ID. A group's ID (negative, e.g. `-1001234567890`) allows every member of that group.

The agent's `send_telegram_message` tool can only reach these chats too. The `notify-telegram` workflow step is not limited, since a person writes the workflow.

## How It Works

1. The bot polls Telegram for incoming messages and drops those from chats it does not allow (see [Who Can Talk to the Bot](#who-can-talk-to-the-bot))
2. Each message is appended to a per-chat session (persistent conversation history)
3. A job is enqueued on the agents queue
4. When the agent finishes, the response is sent back to the originating chat
5. A typing indicator is shown while the agent is processing

If the run fails (for example because the LLM is unreachable or the answer exceeds the maximum response length), the bot sends a short notice instead. The reason is not sent to the chat; find it in the extension log and in the job's log. A cancelled run sends nothing.

## Formatting

Outgoing messages (agent replies, the `send_telegram_message` tool, and the `notify-telegram` workflow step) are rendered as Markdown by default. They are sent as Telegram rich messages, which support GitHub Flavored Markdown: headings, bold/italic, links, lists, task lists, tables, quotes, and fenced code blocks.

- If Telegram rejects a rich message (for example in a chat type that does not support it, or malformed content), the message is sent again as plain text, and a warning is logged.
- Plain text longer than Telegram's 4096-character limit is split into several messages at paragraph or line boundaries.
- Set the **Message format** setting to `plain` to disable Markdown rendering.

## Images

Photos and images sent as files (uncompressed) are downloaded and passed to the LLM together with the message caption.

- Messages with images run on the model selected for the **vision** intent (Settings > Models). If no vision-capable model is available, the default model is used and the image is replaced with a placeholder.
- Albums (several photos sent at once) are combined into a single message and a single agent job.
- Images larger than the **Max image size** setting are rejected, and the bot replies with an error instead of queuing a job.
- Images are stored in the chat session, so they stay part of the conversation context for later turns.

## Settings

<!-- generated:settings telegram -->

Without a default chat ID, the `send_telegram_message` tool and the
`notify-telegram` step need a chat ID in every call. The default chat is useful
for proactive notifications, e.g. from scheduled tasks. See
[Who Can Talk to the Bot](#who-can-talk-to-the-bot) for the allowed chats.

Images above 20 MB are rejected whatever the setting says, since Telegram's Bot
API does not let bots download larger files.

`EXT_TELEGRAM_ALLOWED_CHAT_IDS` also takes a comma-separated list
(`123456789,-1001234567890`).

## Agent Tool

The extension registers a `send_telegram_message` tool that the agent can use to proactively send messages:

**Parameters:**

- `message` (required) - The text to send (Markdown supported)
- `chat_id` (optional) - Target chat ID. Falls back to the configured default. Must be the default chat or one of the allowed chats.

## Workflow Step

The `notify-telegram` step sends a message without an LLM call. Fields:

- `message` (required) - The text to send. Supports `{{template}}` expressions.
- `chatId` (optional) - Target chat ID. Falls back to the configured default.
- `format` (optional) - `markdown` or `plain`. Overrides the **Message format** setting; use `plain` when templated values may contain Markdown characters such as `_` or `*`.

The step reuses the delivery path of the tool, so the bot token stays inside the extension and never appears in workflow files.

## Session Persistence

Each Telegram chat gets its own session. The agent sees the full conversation history when responding, providing multi-turn context. Sessions persist across restarts.

## Reconnection

When the bot token secret is updated via the UI, the bot automatically disconnects and reconnects with the new token. Deleting the token stops the bot entirely.
