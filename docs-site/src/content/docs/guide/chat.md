---
title: Chat
description: Talk to the agent, follow what it does, and choose the model it uses.
---

The **Chat** page is a conversation with Palim's agent. Ask a question, give
it a task, or work something out step by step. The agent answers in text and,
where it helps, shows Palim objects such as a workflow or a file as cards in
the conversation.

![The Chat page: the conversation list on the left, a question about the workflows, the commands the agent ran, and its answer](../../../assets/screenshots/chat.png)

## What the agent can do

The agent works in a sandbox: a shell with commands for Palim and with a
work directory of its own (`AGENT_WORK_DIR`). It cannot reach anything else
on the machine Palim runs on. What it can do depends on the enabled
extensions: each one brings **skills**, instructions the agent reads when a
task needs them, and often commands to go with them.

A few examples:

| Extension    | Lets the agent                                           |
| ------------ | -------------------------------------------------------- |
| workflows    | list, read, write, validate and start workflows          |
| scheduler    | create and run schedules                                 |
| web-fetch    | read web pages and call web APIs (`web fetch`, `curl`)   |
| datatables   | query and change data tables                             |
| wiki         | read and write wiki pages                                |
| converter    | turn PDFs and images into Markdown with the vision model |

Enable or disable extensions under **Settings → Extensions**; see
[Extensions](/extensions/web-fetch/) for each one. Without web-fetch, for
example, the agent has no internet access.

The agent acts with your permissions: it can only see and change what your
account may see and change. Starting a run from a card asks you to confirm
first, because the run's steps may change data or send messages.

## Following what it does

While the agent works, its answer builds up in steps:

- **Thinking**: the model's reasoning before it acts, if the model produces
  any. It is collapsed; select it to read it. To show it expanded by default,
  turn on **Expand thinking by default** under **Settings → Models**.
- **Command chips**: every command the agent ran, such as
  `workflow list`, in the order it ran them. A chip with a book icon means
  it read a skill. Hover over a chip to see the full command.
- **The answer**, in Markdown, with tables, lists and code blocks.

Under a finished answer:

- **Regenerate** asks for the answer again.
- **Copy** copies it as Markdown.
- The small gauge shows how much of the model's context the conversation
  uses. Close to 100 %, the model starts losing the beginning of the
  conversation: start a new chat for a new topic.

To stop an answer while it is being written, use the stop button in place of
the send button. The part already written stays in the conversation, and the
agent knows about it when you write your next message.

Under your own messages, **Edit** changes the message and sends it again:
the answers after it are replaced. **Delete** removes the message and
everything after it.

## Cards

When the agent talks about a Palim object, it can show it as a card instead
of describing it. A card shows the live object, and you act on it right
there:

| Card          | Shows                                         | You can                                   |
| ------------- | --------------------------------------------- | ----------------------------------------- |
| Workflow      | its graph, warnings and last run              | run it, activate a draft, open it         |
| Run           | a run's status and step results, live         | answer a waiting step, cancel, run again  |
| Run form      | the inputs a workflow needs, filled in        | check the values and start the run        |
| Schedule      | when it runs next                             | create a suggested one, run it now        |
| Webhook       | its receive URL                               | copy the URL, create a suggested one      |
| Connection    | a connection and its status                   | fill in the secrets and create it, sign in |
| Secret        | whether a secret is set, never its value      | type in the value                         |
| Variable      | a global variable                             | set or change it                          |
| File          | a file from the work directory                | preview images, Markdown, tables, text    |
| Data table    | its columns and first rows                    | open the table                            |

Secrets never pass through the conversation: when the agent needs one, it
shows a card, and you type the value into the card. The model never sees it.

When the agent suggests a schedule, webhook or connection, the card is a
proposal: nothing exists until you check it and choose **Create**.

## Conversations

The list on the left holds your conversations, newest first. **New Chat**
starts an empty one. Rename a conversation with the pencil icon or delete it
with the trash icon.

Conversations belong to the account that started them and stay on the
server, so they are the same on every device you sign in from.

## Choosing the model

The model is set for all of Palim, not per conversation, under
**Settings → Models**:

![The Models tab in Settings: the default model with its reasoning level, the thinking option, and the models per intent](../../../assets/screenshots/settings.png)

- **Default Model** answers the chat and runs agent steps in workflows. The
  list shows the models your endpoint offers; the refresh button reloads it.
- **Reasoning** sets how much the model thinks before answering, from **Off**
  to **Extra high**. **Default** leaves it to the model server. More reasoning
  makes answers slower but helps with multi-step tasks.
- **Intent Models** assign a different model to a kind of task: **Vision**
  for reading images and scanned documents, **Embedding** for semantic
  search. An intent left on **Default** uses the default model.

Changes apply from the agent's next job on; an answer already being written
keeps its model.

The chat works best with a model that handles tool calls reliably: everything
the agent does, it does through commands.

## Next steps

- [Building Workflows in the Chat](/guide/workflows-in-chat/): turn what
  you did in the chat into a workflow, or design a new one together with the
  agent.
- The [Quickstart](/start/quickstart/) walks through both in ten minutes.
