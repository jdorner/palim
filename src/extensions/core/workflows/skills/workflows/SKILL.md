---

name: workflows
description: Overview and CLI usage for multi-step workflow pipelines - what workflows are, when to use them, how they are started (by hand, schedule, webhook, file change, or a form submitted in the portal), tasks for people (approvals, forms to check), and the workflow command reference
---

# Workflow Pipelines

## Overview

Workflows chain multiple agent jobs into a directed acyclic graph (DAG) where the output of one step feeds into the next. Definitions are JSON5 files stored in `workflows/`. The system watches this directory and hot-reloads definitions on any change.

A workflow is a set of named `steps` plus an `edges` array that wires them together. This graph model supports:

- **Sequential chains** - edge from one step to the next
- **Parallel fan-out** - a step with multiple outgoing edges dispatches all successors at once
- **Join / convergence** - a step with multiple incoming edges waits until all predecessors resolve before running
- **Control flow** - conditional branching (`if`, `case`), data-driven iteration (`iterator`/`aggregator`), external signal gates (`waitFor`), human approvals and input (`humanTask`), and cross-workflow signaling (`emit`)

## Related skills

This skill covers the concept and the CLI. For the details, read the companion skills:

- **Authoring a definition** (schema, edges, prompts, per-step tools/skills, template variables, secrets, triggers, worked examples, execution model): run `skill read workflow-writing`
- **Turning a task solved in this chat into a workflow** (keep the calls that worked, parameterize inputs, test before the user approves it): run `skill read workflow-crystallize`
- **Designing a new process with the user** (interview, write early, grow it one confirmed change at a time, human tasks and their branches): run `skill read workflow-design`
- **Step type reference** (every step type's fields, examples, and behavior, including types added by extensions): run `workflow step-types`, then `workflow step-types <type>`

## When to use

- When the user wants to create a new multi-step pipeline
- When the user wants a task just solved in this chat turned into a workflow ("make that a workflow", "automate what we just did"): read `workflow-crystallize`
- When the user describes a process that does not exist yet ("build me a workflow that...", "I need an approval process for..."): read `workflow-design`
- When people should submit something in the portal (a form, photos, files) or check, correct and approve something there: that is a workflow with a `portal` trigger and a `humanTask` step. Read `workflow-design`
- When the user wants to modify, inspect, or delete an existing workflow
- When the user asks about chaining agent tasks, automations, or pipelines
- When the user needs parallel execution, joins, conditional logic, data-driven loops, approval gates, or inter-workflow coordination

## Telling people about their tasks

A `humanTask` step notifies everyone it is assigned to by itself, through the channel of their account (e.g. e-mail): when the task is created, reassigned to them, or due (`dueIn`). So when the user wants the people who handle a task to be notified ("the approvers should get a message when a request comes in"), do NOT add a `notify-*` step or a workflow for it:

1. Run `workflow outline <name>`: it shows `notify assignees: on` or `off` for the task. If it is off, offer to remove `"notify": false` from the step.
2. Run `workflow assignees`: it says whether a notification channel is set up. If none is, tell the user that an administrator enables the extension **email**, selects a mail connection in its settings, and enters the people's e-mail addresses on the Users page.
3. Tell the user the result. If it is on and a channel is set up, nothing has to be changed.

Only a message to someone else than the assignees (a shared team channel, a manager, another system) is a workflow of its own, with the trigger `human-task` (new tasks) or `human-task-due` (tasks still open when due): see `workflow trigger-types human-task`.

## Duplicate/Similar Workflow Guardrail

**CRITICAL: Before creating a new workflow, you MUST check if a similar workflow already exists. If a user requests a new workflow (e.g., a new schedule or a new webhook trigger) that is highly similar to an existing one (e.g., same purpose, same target like Telegram, similar frequency), you MUST list the existing workflow(s) to the user and ask for clarification on whether they want to modify the existing one or create a new one.**

## Command reference

```sh
workflow list                          # list all workflow definitions
workflow step-types                    # list all step types (engine + extension-registered), one line each
workflow step-types "<type>"           # full reference of one step type: fields, result, examples, behavior
workflow step-types --search "<terms>" # find step types by keyword (e.g. "email", "loop", "notify")
workflow connections                   # list the connections (sign-ins to APIs and services) a step can name
workflow connections --capability http # only connections with one capability
workflow assignees                     # list the users and roles a humanTask or portal trigger can name, and what they can do
workflow trigger-types                 # list the trigger types extensions add (beyond the built-in ones)
workflow trigger-types "<type>"        # payload fields, refs, and docs of one extension trigger type
```

Whenever the result is user-facing, present it as a table.

Use `workflow step-types` to discover which step types are available in this deployment, including any contributed by external extensions. Before using a step type in a definition, read its reference with `workflow step-types <type>`.

```sh
workflow read "<name>"                 # display full JSON5 content
workflow outline "<name>"              # steps in order, where each leads, and the warnings
workflow write "<name>" "<json5>"      # create or overwrite (validates first)
workflow write "<name>" --file "<path>"    # same, JSON5 read from a file in the work directory
workflow set-step "<name>" "<slug>" "<json5>" [--after "<slug>"] [--branch "<key>"]  # create or replace one step
workflow set-step "<name>" "<slug>" --file "<path>" [--after ...]  # same, step JSON5 read from a file
workflow remove-step "<name>" "<slug>"           # remove a step and its edges
workflow add-edge "<name>" "<from>" "<to>" [--branch "<key>"]     # add an edge
workflow remove-edge "<name>" "<from>" "<to>" [--branch "<key>"]  # remove an edge
workflow set-meta "<name>" "<json5>"   # set description, group, trigger (null removes description or group)
workflow add-loop "<name>" "<slug>" --over "<list>" [--as "<alias>"] --from "<first>" --to "<last>"  # wrap steps in a per-item loop
workflow validate "<name>"             # validate against schema
workflow rename "<name>" "<new-name>"  # rename; versions and runs move along once the user approves the new name
workflow delete "<name>"               # delete a workflow file (its versions and runs stay until the user deletes them in the workflow list)
workflow trigger "<name>" "<payload>"  # run the file (payload optional, use "" if empty)
workflow runs "<name>"                 # list recent runs with status
workflow logs "<run-id>"               # show per-step execution logs
workflow wait "<run-id>" [--timeout "<seconds>"]  # wait until the run ends or waits for input, then show its logs
workflow cancel "<run-id>"             # cancel a running or waiting run (it ends failed and stays listed)
```

## Creating a workflow

For the full schema, edges, prompts, template variables, and triggers, run `skill read workflow-writing`. A minimal two-step pipeline:

```sh
workflow write "my-pipeline" '{
  "name": "my-pipeline",
  "description": "A simple two-step pipeline",
  "trigger": { "type": "manual" },
  "steps": {
    "step-one": {
      "type": "agent",
      "tools": [],
      "prompt": "Generate a haiku about coding.",
    },
    "step-two": {
      "type": "agent",
      "tools": [],
      "prompt": ["Translate this haiku to French:", "{{steps.step-one.result}}"],
    },
  },
  "edges": [
    { "from": "step-one", "to": "step-two" },
  ],
}'
```

## Modifying a workflow

Change an existing workflow with one edit command per change, so the parts you were not asked about stay exactly as they are:

```sh
workflow outline "my-pipeline"
workflow set-step "my-pipeline" "step-two" '{ "type": "agent", "tools": [], "prompt": "Translate this haiku to German: {{steps.step-one.result}}" }'
workflow set-step "my-pipeline" "step-three" '{ "type": "agent", "prompt": "Count the words: {{steps.step-two.result}}" }' --after "step-two"
```

- `set-step` replaces the whole step. A new step needs `--after`; after an `if`, `case`, or `iterator`, add `--branch`. For a long prompt, pass the step JSON5 in a file with `--file "<path>"`.
- For a per-item loop, write the steps for one item, then run `workflow add-loop` (`workflow-writing`, "Loops").
- Each command validates first and writes nothing when the result would be invalid; the error says what to change first. On success it prints the outline and the warnings.
- Every field the command does not address is kept. The approved version keeps running until the user approves your change.
- For a change to the whole file, use `workflow read` and `workflow write` as before.
- **To rename a workflow, always use `workflow rename`.** Never write it under a new name and delete the old one. Until the user approves the new name, nothing starts it, so run `present workflow "<new-name>"` afterwards. Then change the `start-workflow` steps in other workflows that start the old name, and tell the user that secrets and connections that allow `workflow:<old-name>` must allow the new name.

## What runs: your file or the approved version

You write the workflow file. What starts on its own is the version the user approved, so nothing you write goes live by itself.

- **New workflow:** nothing starts it automatically. The user clicks **Approve** (runs only by hand) or **Approve and activate** (also starts automatically) in its workflow card or in the workflow editor.
- **Changed workflow:** triggers, other workflows, the portal, and the user's own runs keep using the approved version until the user approves the change. They can also discard it; then the file is the approved version again. Tell the user that the change waits for them.
- **`workflow trigger` runs your file.** While it is not approved, that is a test run: secrets and connections granted to the workflow are refused, and steps that need them fail. Everything else is real: messages are sent, files are written, and human tasks go to the people they are assigned to.
- **A workflow with secrets or connections** can only be tested completely after an approval. Ask the user to click **Approve** (not "Approve and activate"), then run `workflow trigger`. After each further change, ask again.
- **Who may approve and test:** only users with the permission `workflows:manage`. For everyone else, and inside a workflow step, `workflow trigger` runs the approved version (it says so) and fails when there is none. Then ask the user to have someone with that permission approve it.
- **What a run may do** depends only on the approved workflow: the tools and skills of its steps. The permissions of whoever starts it play no role.
- **Broken by a change:** the user can compare and restore every earlier version on the **Versions** tab of the workflow's page. Point them there instead of rebuilding an old version from memory.
- You cannot approve, activate, discard, or restore, and you must not try to. Only the user can, signed in.
- `workflow list` shows `not approved`, `change not approved`, and `automatic starts off`.

## Chat cards

In a chat, show Palim objects as cards with the program `present` (`present --help` lists the types). A card loads the object live, so the user sees its current state and can act on it in the card. You get back one line: what the card shows. Cards only appear in a chat; in a workflow step, skip them.

- `workflow write` shows the workflow card and `workflow trigger` the run card by themselves. Their output says `Card shown: ...`; do not present the same object again.
- After a series of edit commands (`set-step`, `add-edge`, `set-meta`, ...), run `present workflow "<name>"` once at the end, not after every command.
- **Missing prerequisites become setup cards.** When a warning or an error says something the workflow needs does not exist or does not allow the workflow, show a card for it instead of telling the user to go to another page. The workflow commands print the `present` call under such warnings ("Missing prerequisites"): fill in its `<...>` parts and run it. Put the workflow's identity into `consumers`:

  | Warning                                                | Card                                                                                                                                              |
  | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `Connection "<name>" does not exist`                   | `present connection "<name>" --data '{"type":"http","authMode":"bearer","config":{"baseUrl":"https://..."},"consumers":["workflow:<workflow>"]}'` |
  | `Connection "<name>" does not allow this workflow`     | `present connection "<name>" --data '{"consumers":["workflow:<workflow>"]}'`                                                                      |
  | `Secret "<KEY>" not found in vault` or `access denied` | `present secret "<KEY>" --data '{"consumers":["workflow:<workflow>"]}'`                                                                           |
  | `Variable "<KEY>" not found`                           | `present variable "<KEY>"`                                                                                                                        |
  | `Schedule "<id>" does not exist`                       | `present schedule "<id>" --data '{"name":"...","pattern":"0 9 * * 1-5","tz":"Europe/Berlin"}'`                                                    |
  | `Webhook "<slug>" does not exist`                      | `present webhook "<slug>" --data '{"name":"...","authType":"hmac-sha256"}'`                                                                       |

  One card per missing object. The user creates it in the card; nothing exists before they do. Never put a secret value, token or password into `--data`, and never ask for one in the chat: the user types it into the card.
- **Starting a run with values:** instead of asking for the payload in the chat, show `present run-form "<name>" --data '{"<field>":"<proposed value>"}'` (fields from the trigger's `outputSchema`). The user checks the values and starts the run in the card.
- **Results in files:** show a file the run or you wrote (a report, a CSV, an image) with `present file "<path>"` instead of pasting its content into your answer.
- The user may act in a card (approve the workflow, start a run, create a connection). Do not assume they did: check (`workflow outline`, `workflow runs`, `workflow connections`) or ask before you rely on it.

## Notes

- Always ask for approval before triggering a workflow run! In a chat, a run form (`present run-form`) lets the user start it themselves.
- After `workflow trigger`, run `workflow wait "<run-id>"` once instead of calling `workflow runs` or `workflow logs` repeatedly. It returns when the run completes or fails (with the logs), or when it waits for a signal or a human task (with what it waits for). After the timeout (default 300 seconds) it prints the step statuses; run it again to keep waiting.
