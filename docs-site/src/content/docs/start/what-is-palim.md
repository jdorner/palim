---
title: What is Palim?
description: A plain-language introduction to Palim for people who want to use it, not build it.
---

Palim is an AI agent that runs on your own machine and turns chats into
workflows. It connects to a language model (local or remote) and turns it into
an assistant that can work with your files, run scheduled tasks, process
documents, and talk to your other services.

## What makes it different

Most AI tools live in the cloud and only see what you paste into them. Palim is
the opposite: it runs where your data already is. You give it a single folder to
work in, and it reads, writes, and organizes files inside that folder while
staying isolated from the rest of your system.

Instead of a fixed set of buttons, Palim works through a sandboxed shell.
Capabilities are added as commands, which keeps everything uniform and
composable as you grow your setup.

## What you can do with it

- **Chat** with full conversation history that persists between sessions.
- **Process documents** by dropping PDFs or images into a watched folder and
  getting structured markdown back.
- **Automate routines** with scheduled tasks and multi-step workflows that run
  in the background.
- **Connect services** through webhooks, a Telegram bot, or any MCP server, and
  start workflows from MCP clients such as Claude Code.
- **Use Data Tables** (an optional extension) to keep typed JSON rows available
  to workflows and agents.
- **Involve people when needed** with the experimental portal and human tasks
  when an operator enables `HITL_ENABLED=true`.
- **Stay private** by pointing Palim at a local model so nothing leaves your
  network.

Data Tables and the portal are optional capabilities, not default requirements.
See [Data Tables](/extensions/datatables/) and
[Portal](/guide/portal/) for their setup and access rules.

## How it is organized

You interact with Palim mainly through its web UI, which shows your chats, jobs,
schedules, and workflows in real time. Behind the scenes, every piece of work
(a chat message, a scheduled task, a file drop) becomes a job that is queued,
processed, and logged so you can always see what happened.

Ready to run it? Head to [Installation](/start/installation/).
