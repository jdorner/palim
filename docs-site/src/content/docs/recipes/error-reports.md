---
title: Reporting Failures
description: Let an agent look into every failed job and write a report on the cause.
---

When a scheduled task or a workflow step fails, you usually want to know why
without digging through logs. This recipe sets up a workflow that starts on
every failure, lets an agent look for the cause, and writes a short report into
your working directory.

## How it works

The [Error Workflow](/extensions/error-workflow/) extension adds the trigger
**Job failed**. Every active workflow with this trigger starts when a job fails,
and receives the failure as its trigger payload: the queue, the error message,
the job's last log lines, and for a workflow step the workflow, run, and step.
What happens next is up to the workflow. Here, an agent step reads what it
needs, looks for the cause, and writes a Markdown report.

```
<work dir>/
  reports/errors/   <- one report per failure
```

## Set it up

### 1. Turn on error-workflow

Open **Settings > Extensions** and switch on **error-workflow**. By default it
watches agent jobs (scheduled tasks, file watcher jobs, Telegram replies) and
workflow steps; the gear icon opens its settings if you want to change that.

### 2. Ask the chat for the workflow

Open **Chat** and describe what should happen on a failure:

```
Create a workflow with the trigger Job failed: for every failed job or workflow
step, an agent finds out why and writes a short report to reports/errors/, one
Markdown file per failure. The agent must only read, never change anything.
```

Naming the trigger matters: without it, the model may build a webhook that
something else has to call. Palim writes the workflow with an agent step that
investigates and writes the report, and shows it as a card in the chat. If it
sums up its plan and asks first, answer `Yes, go ahead.` The
workflow's name and its exact prompt depend on the model:

![The error workflow in the editor: the trigger Job failed, followed by an agent step that investigates and writes the report](../../../assets/screenshots/error-reports-workflow.png)

### 3. Activate it

The chat writes every new workflow as a **draft**: you can run it by hand, but
no trigger starts it. Click **Activate** on the workflow card in the chat and
confirm. From now on every failure starts it.

### 4. Try it

Let a workflow fail on purpose. Ask the chat:

```
To test it, create a workflow test-failure whose only step fails with the
message "The export server did not answer", and run it.
```

The test workflow fails at once, and a few seconds later the error workflow
starts. The chat follows both runs and sums up what happened:

![The chat after the test: the test workflow failed as intended, the error workflow started, and its agent wrote one report](../../../assets/screenshots/error-reports-chat.png)

The run of the error workflow is also on its **Runs** tab:

![A completed run of the error workflow, started by the test failure](../../../assets/screenshots/error-reports-run.png)

When it has finished, the report is in `reports/errors/`. In our run, the agent
read the test workflow and recognized the failure as deliberate:

```markdown
# Job failure report: 01a27fba-…

- **Workflow:** `test-failure`, step `fail-on-purpose` (queue `workflows:steps`, source `workflows`)
- **Error:** `The export server did not answer`
- **Recent logs:** none available

## Likely cause

This was a **deliberate test failure, not a real export-server outage**.

Evidence:
- `workflows/test-failure.json5` defines a step `fail-on-purpose` of type
  `fail` with exactly the message `The export server did not answer` — the
  failure message is hard-coded, not produced by a real server call.
- …
```

Afterwards, delete the `test-failure` workflow and the test report.

:::note
Failures of the error workflow itself never start it again, so a broken error
workflow can't run in a loop. They appear in the server log instead.
:::

## Variations

- **Get a push notification.** Ask the chat to add a step that sends the job
  and the error message with [ntfy](/extensions/ntfy/) or
  [Telegram](/extensions/telegram/) after the report is written.
- **Several reactions.** Any number of workflows can use the trigger **Job
  failed**, for example one that writes reports and a separate one that only
  notifies you. Each of them starts for every failure.
- **Only some failures.** The **Monitored Queues** setting of error-workflow
  picks the sources: agent jobs, chat turns, workflow steps, or the job queues
  of an extension. Within a workflow, an `if` step can look at
  `trigger.payload.source` or `trigger.payload.workflow.workflowName`.
- **Coming from the Error Analyzer?** The deprecated
  [Error Analyzer](/extensions/error-analyzer/) wrote similar reports with a
  fixed prompt. Switch it off once your error workflow runs, or every failure
  gets two reports.
