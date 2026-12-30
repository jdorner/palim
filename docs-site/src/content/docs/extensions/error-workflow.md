---
title: Error Workflow
description: Starts your workflows with the trigger Job failed for every failed job or workflow step.
---

The Error Workflow extension watches failed jobs and workflow steps and adds the trigger **Job failed**. Every approved workflow with this trigger and **Automatic starts** on starts for each failure, so your workflows decide what happens: an agent that looks for the cause and writes a report, a push notification, a ticket. It replaces the [Error Analyzer](/extensions/error-analyzer/), which always ran the same analysis agent.

For a complete example, see the recipe [Reporting Failures](/recipes/error-reports/).

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "error-workflow". Optional extensions start disabled; the trigger **Job failed** is available only while the extension is on.

## The trigger Job failed

Pick **Job failed** as the trigger of a workflow in the editor, or ask for it in the chat ("when a job fails, …"). Several workflows can use it, for example one that writes a report and one that sends a push notification. Workflows that are [not approved](/reference/workflows/definitions/#approval) or have automatic starts off don't start.

The workflow receives the failure as `{{trigger.payload}}`: the source and
queue, the error message, the job's last log lines, and for a workflow step the
workflow, run, and step. The editor knows these fields, so you don't declare an
output schema. The reference page [Job failed](/reference/trigger-types/job-failed/)
lists them all.

Failed steps of a run that the trigger started never fire it again, so a broken error workflow can't start itself in a loop. The server log notes each such failure.

## Settings

<!-- generated:settings error-workflow -->

### Monitored Queues

Which failures fire the trigger:

| Source         | What it monitors                                                          |
| -------------- | ------------------------------------------------------------------------- |
| `agents`       | One-shot agent jobs: scheduled tasks, Telegram replies, file watcher jobs |
| `chat`         | Chat turns                                                                |
| `workflows`    | Failed workflow steps                                                     |
| extension name | All job queues of that extension, e.g. `converter`                        |

The sources don't overlap: a failed workflow step counts only under `workflows`, even when it runs an agent.

With no source selected, workflows with the trigger show a warning that they don't start.
