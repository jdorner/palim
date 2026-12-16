---
title: Error Workflow
description: Starts your workflows with the trigger Job failed for every failed job or workflow step.
---

The Error Workflow extension watches failed jobs and workflow steps and adds the trigger **Job failed**. Every enabled workflow with this trigger starts for each failure, so your workflows decide what happens: an agent that looks for the cause and writes a report, a push notification, a ticket. It replaces the [Error Analyzer](/extensions/error-analyzer/), which always ran the same analysis agent.

For a complete example, see the recipe [Reporting Failures](/recipes/error-reports/).

## Enabling

Enable the extension in the web UI under **Settings > Extensions** by toggling the switch next to "error-workflow". Optional extensions start disabled; the trigger **Job failed** is available only while the extension is on.

## The trigger Job failed

Pick **Job failed** as the trigger of a workflow in the editor, or ask for it in the chat ("when a job fails, …"). Several workflows can use it, for example one that writes a report and one that sends a push notification. Drafts and disabled workflows don't start.

The workflow receives the failure as `{{trigger.payload}}`. The editor knows these fields, so you don't declare an output schema:

| Field          | Content                                                                           |
| -------------- | --------------------------------------------------------------------------------- |
| `source`       | Monitored source: `agents`, `chat`, `workflows`, or an extension name             |
| `queueName`    | Queue of the failed job, e.g. `agents` or `workflows:steps`                       |
| `failedJobId`  | ID of the failed job                                                              |
| `failedReason` | Error message                                                                     |
| `failedAt`     | Time of the failure (ISO timestamp)                                               |
| `jobLogs`      | Last 30 log entries `{ message, timestamp }`; empty for workflow steps            |
| `workflow`     | `{ workflowRunId, workflowName, stepSlug }` for a failed workflow step, else null |

Failed steps of a run that the trigger started never fire it again, so a broken error workflow can't start itself in a loop. The server log notes each such failure.

## Settings

All settings are configurable in the web UI under **Settings > Extensions > error-workflow**.

### Monitored Queues

Which failures fire the trigger:

| Source         | What it monitors                                                          |
| -------------- | ------------------------------------------------------------------------- |
| `agents`       | One-shot agent jobs: scheduled tasks, Telegram replies, file watcher jobs |
| `chat`         | Chat turns                                                                |
| `workflows`    | Failed workflow steps                                                     |
| extension name | All job queues of that extension, e.g. `converter`                        |

The sources don't overlap: a failed workflow step counts only under `workflows`, even when it runs an agent.

Default: `agents` and `workflows`. With no source selected, workflows with the trigger show a warning that they don't start.

## Environment Variable Override

| Setting           | Environment Variable                  |
| ----------------- | ------------------------------------- |
| `monitoredQueues` | `EXT_ERROR_WORKFLOW_MONITORED_QUEUES` |

Environment variables take precedence over UI settings.
