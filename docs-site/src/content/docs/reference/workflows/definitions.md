---
title: Workflows
description: Multi-step job pipelines defined as a directed acyclic graph in JSON5.
---

The Workflows extension enables multi-step job pipelines defined in JSON5. A workflow is a directed acyclic graph (DAG): a map of named `steps` plus an `edges` array that wires them together. This supports sequential chains, parallel fan-out, join/convergence barriers, and control flow. Definitions are loaded from the work directory and hot-reloaded on file changes.

This is a core extension and cannot be disabled.

## How It Works

1. Workflow definitions are loaded from `workflows/*.json5` in the work directory
2. The directory is watched for changes and definitions are hot-reloaded automatically
3. Workflows are triggered by events (webhooks, schedules, file watchers) or manually
4. When a run starts, all root steps (no incoming edges) start at the same time
5. A step runs once all its incoming edges are resolved (join barrier); independent branches and different runs execute in parallel (see [Parallel steps and shared data](#parallel-steps-and-shared-data))
6. Real-time status updates are pushed to the web UI via WebSocket

### Parallel steps and shared data

Palim does not limit how many steps run at the same time. A long step, such as an agent waiting for its model, never holds up other branches or runs. The passes of an `iterator` still run one after the other.

Agent steps all send their requests to the inference endpoint, which decides how many it works on at once. When it lets a request wait without any reply, the connection ends after some minutes and the request is sent again, twice at most. An endpoint that refuses requests when it is busy (status `429`) also gets two quick retries; after that the step fails. Prefer an endpoint that queues requests.

**Palim guarantees no order between steps that run in parallel, and does not protect data they share.** That is up to the workflow:

| Where the data lives | Writing from several steps or runs at once |
| --- | --- |
| [Data Tables](/guide/data-tables/) | Safe: each write step is one transaction |
| An external database or API | As safe as that system makes it |
| One file that several runs change (Excel, CSV, JSON) | Not safe: a run can overwrite the changes of another without an error |
| A file of its own per run, e.g. with `{{run.id}}` in its name | Safe: nothing is shared |

- Steps of one run that must happen in order need an edge between them.
- Reading a value in one step and writing it back in a later one is not safe in a data table either: another run can change the value in between.
- When a step fails, the run stops its other running steps. A parallel branch may already have done something by then, such as sending a message.

### Editing a workflow while it runs

A run keeps the definition it was started with until it ends, even if it waits for days. Editing the workflow, or deleting its file, affects only runs started afterwards, and the run page shows the steps as they were when the run started. To apply a change to a waiting run, cancel it and run it again: a re-run uses the current definition.

The run page and the workflow's run list show which **version** a run executes. Each workflow counts its versions from 1. A run gets a new version when the definition has changed since the last run; saving alone does not create one, and a changed `description` or `group` does not count. Undoing a change brings the earlier number back while that version is still stored. Versions without runs are deleted, so numbers can have gaps, but a number is never reused for a different definition while the workflow exists.

Runs started before Palim stored definitions with runs still follow the current file and show no version.

## Web UI

The extension registers a **Workflows** page in the sidebar where you can view workflow definitions, trigger runs, and inspect run status with per-step execution logs. On the run page, selecting a step that ran as a job shows its **Result** and **Logs** in tabs, and selecting the trigger shows the payload the run started with. Results and payload are shown only to the user who started the run and to admins. The run page's header links to the workflow, and the pencil button in a step's or the trigger's panel opens the workflow editor with that step (or the trigger) selected, so a failed step can be fixed right away.

### Run with payload

A workflow **asks for a payload** when its trigger declares an `outputSchema` or a step template reads `trigger` (for example `{{trigger.payload.id}}`). Its **Run** actions (workflow page, workflow list, chat card) open the payload dialog first; the Run menu on the workflow page offers **Run without payload** instead. Any other workflow starts at once, and the Run menu offers **Run with payload**. Only templates are seen: a custom step type that reads the payload in its code does not make a workflow ask.

The dialog sends the JSON you enter as the trigger payload (`{{trigger.payload}}`). It starts with the payload you last started this workflow with (remembered per user in this browser, up to 64 KB). Without one, it starts with one placeholder per field of the trigger's payload schema, declared or built into the trigger type (`""` for strings, `0` for numbers, `false` for booleans, `[]` for arrays, nested objects filled in the same way); otherwise with `{}`. **Take from…** above the field puts the schema template, the last used payload, or the payload of one of the workflow's last ten runs into the field (a run's payload only for the user who started it and for admins). Invalid JSON is rejected before anything is sent.

## Approval

The workflow file is a **working copy**: the agent, an editor, or a script can change it at any time. What runs is the version a signed-in user with `workflows:manage` **approved**, which Palim keeps in its database. Changing the file therefore changes nothing that runs until someone approves the change.

| State | Badge in the list | What runs |
| ----- | ----------------- | --------- |
| Not approved | **Not approved** | Nothing, except a [test run](#test-runs) |
| Approved | none | The approved version, which equals the file |
| Change pending | **Change pending** | The version approved before, until the change is approved |

- **Approve** on the workflow's page or on its [card in the chat](#cards-in-chat) approves the definition shown. If the file changed since then, Palim refuses and asks you to look again.
- **Approve and activate**, offered for the first approval, also turns on the automatic starts. A later approval leaves that switch as it is.
- **Discard change** writes the approved version back to the file.
- **Saving in the editor** approves what you save.

An approved workflow may do what its steps say, no matter who or what starts it: its steps act as the built-in `system:workflows` account, not as the person who started the run. The starter is recorded only so that they can see the results. See [Who may do what with workflows](/guide/users-and-roles/#who-may-do-what-with-workflows).

Changes to comments, formatting, `description`, and `group` need no approval. While the file is invalid, the approved version keeps running. When the file is deleted, nothing starts any more; the workflow list then offers to [restore](/guide/workflow-editor/#when-the-file-is-missing) the approved version.

Approval covers the workflow definition only. If a step runs a script from the work directory or tells an agent to read a file there, a change to that script or file takes effect without an approval.

### Automatic starts

The switch **Automatic starts**, in the workflow list and on the workflow's page, decides whether a workflow may start without a person asking for it: from its trigger, from another workflow (`start-workflow`, `ctx.workflows.dispatch`), or from the portal. It needs an approved version. While it is off, you can still run the workflow by hand.

A `start-workflow` step whose target is not approved or has its automatic starts off gets a warning, since the step fails with `Workflow is not approved: <name>` or `Automatic starts are off for workflow: <name>`.

### Test runs

Starting a workflow by hand in the UI, over the API, or over MCP runs the approved version. The agent's `workflow trigger` in the chat runs the file instead. While the file is not approved, that is a **test run**, marked with a **Test run** badge. Only a user with `workflows:manage`, or the agent chatting with one, may start it. For everyone else, and for agents in workflow steps, `workflow trigger` runs the approved version and says so, or fails when there is none.

A test run behaves like a real run, with one difference:

- **No secrets or connections.** Those granted to the workflow are refused, and steps that need them fail. The run uses the consumer `workflow-test:<name>`, which `workflow:<name>` and `workflow:*` do not match. To test a workflow that needs them, approve it without activating it.
- **Everything else is real:** files are written, messages are sent, and human tasks go to the people they are assigned to.

### Workflows from before approvals

On the first start with a version that has approvals, Palim takes over the existing workflows as approved, with automatic starts on, so they keep running. Workflows with `"draft": true` or `"enabled": false` did not start on their own before and stay unapproved. Both fields have no effect any more and can be removed from the files.

## From chat to workflow

Solve a task with the agent in chat, then ask it to turn the result into a workflow ("make that a workflow", "do this every morning"). The agent follows its `workflow-crystallize` skill: it lists the calls it made, keeps only the ones whose results were used, turns values that change between runs into `{{trigger.payload.<field>}}` inputs, maps each call to the most deterministic step type, and shows you the mapping for approval. It writes the workflow with the trigger you asked for, offers one [test run](#test-runs) with this conversation's values, and leaves the [approval](#approval) to you.

## Designing a workflow in chat

Describe a process that does not exist yet ("I need an approval process for expenses") and the agent designs it with you, following its `workflow-design` skill. It asks one topic at a time, in this order: what starts the workflow and which values change per run, the main path, where a person decides or supplies data (who, which choices, which form fields, what happens on a deadline), what follows each choice, and how the run ends. It writes the workflow as soon as the main path is known, then adds one change per turn, validating each one. After every change it shows an outline of the steps and a list of open points, such as a human task outcome that has no branch yet. It offers one test run per branch; for a human task you give the answer in the portal. The [approval](#approval) stays with you.

## Cards in chat

In chat, the agent can show a workflow or a run as a card (`present workflow <name>`, `present run <run-id>`). A card loads its object live with your permissions, so an older card shows the current state, and a deleted object shows as no longer available.

- A **workflow** card shows the description, the graph with its warnings, and the last run. A workflow that is not approved, or has a pending change, can be [approved](#approval) from the card. **Run** asks for confirmation first, or opens the payload field when the trigger declares an `outputSchema`; the new run then shows up as the last run.
- A **run form** card (`present run-form <name> --data '{"customer":"ACME"}'`) starts a workflow with a payload. Its form is built from the trigger's `outputSchema` and prefilled with the values the agent proposes; without a declared schema it is a JSON field. You check the values and click **Run**; each run you start is linked in the card. `present` refuses proposed fields the trigger does not declare.
- A **run** card shows the run's status on the graph, why it failed, and, once it is finished, the results of its last steps (to the user who started it and to admins). A step waiting for a signal shows the signal form, a human task its task. A running run can be cancelled, a finished one run again.

## Trigger Types

| Type          | Description                                 | Source                                |
| ------------- | ------------------------------------------- | ------------------------------------- |
| `manual`      | Triggered via API or UI                     | User action                           |
| `webhook`     | Triggered by an incoming webhook            | Webhooks extension                    |
| `schedule`    | Triggered by a cron/interval schedule       | Scheduler extension                   |
| `filewatcher` | Triggered by a file system event            | File Watcher extension                |
| `portal`      | Submitted by an end user through the [portal](/guide/portal/#starting-workflows-from-the-portal) | Portal |

Webhook, schedule, and file-watcher triggers require `ref`, which must match the slug/ID of the corresponding integration. Manual and portal triggers must omit `ref`; a portal trigger uses its optional `portal` configuration instead.

Extensions can add further trigger types for events they detect (see [Custom Workflow Trigger Types](/developers/extensions/workflow-trigger-types/)). They appear in the editor's trigger type picker, come with their own payload schema, and are listed by `workflow trigger-types`. Several workflows can use the same type; each starts when the extension fires it. Palim itself adds `human-task` and `human-task-due` this way (see [Notifying assignees](#notifying-assignees)). A type that names sources (refs) needs a `ref`, otherwise none is allowed. A workflow whose trigger type no active extension registers (the extension is disabled or removed) stays loaded and editable, gets a warning, and does not start.

## Step Types

Steps are entries in the `steps` map (keyed by slug — the slug is the key, not a field inside the object).

### Agent Steps

Run an AI agent with a prompt, optional tools, and optional skills:

```json5
"analyze-data": {
  "type": "agent",
  "prompt": "Analyze the incoming data and write a summary.",
  "tools": ["write_file", "exec"],
  "skills": ["wiki"]
}
```

The result is the agent's text answer. With an `outputSchema` (for example `{ category: "string", total: "number", day: "date" }`; type hints, not JSON Schema, see [the shorthand](/developers/extensions/workflow-step-types/#hand-authored-output-schemas-in-workflow-definitions)), the prompt also asks for one JSON object of that shape, and the parsed object becomes the result, so later steps can read `{{steps.<slug>.result.category}}`. Every declared field must be present with its type, a `"date"` must be written `YYYY-MM-DD`, and `null` is accepted only for a field with the hint `"any"`; extra fields are kept. A bare `{{steps.<slug>.result}}` then gives that object as JSON text, not the model's prose. An answer that does not match gets one follow-up asking for a corrected answer. If that one does not match either, the step fails and the error lists the mismatches.

### HTTP Request Steps

Make an outbound HTTP request (provided by the `core-wf-steps` extension):

```json5
"notify-api": {
  "type": "http-request",
  "url": "https://api.example.com/notify",
  "method": "POST",
  "body": "{\"status\": \"complete\"}"
}
```

The `http-request` step type supports additional options: custom `headers`, `timeout` (ms), `responseFormat` (`"json"` or `"text"`), and `expectedStatus` (array of acceptable status codes).

### Control Flow Steps

- `if` - conditional branching; branches are expressed as edges with `branch: "then"` / `branch: "else"`
- `case` - multi-way branching; `paths` is an array of branch key strings, branches connected via `branch` edges. When nothing matches, the run takes the branch named by `default` (a path key or a key of its own), or else an edge with `branch: "default"`; without either, the run fails
- `iterator` / `aggregator` - run the body steps between them once per item of a list, one item after the other. The aggregator's result is `{ results, totalItems, succeeded, failed }`. `results` has one object per pass, keyed by the slug of every body step that ran in that pass; a step on a branch not taken in that pass is absent. A branch inside the loop may end before the aggregator, for example an `if` without an `else` edge that filters items: that pass is then done and the next item follows. An empty list skips the body, and `results` is empty. So it is when the loop is on a branch not taken but another step also leads to the aggregator. A step that follows a body step but does not lead to the aggregator is outside the loop and runs at most once, after the first pass; the validation warns about it. A failed body step fails the run, so `succeeded` always equals `totalItems` and `failed` is 0; neither counts categories. Count those from `results` instead. A loop cannot contain another loop: such a workflow is refused. Use one loop over all inner elements instead, e.g. `"items": "{{ flatten(pluck(trigger.payload.mails, 'attachments')) }}"`.
- `waitFor` - pauses its own branch until an external signal arrives (blocks only its successors, not the whole run)
- `humanTask` - asks a person in the portal and pauses its own branch until they answer (see [Human Tasks](#human-tasks))
- `emit` - broadcasts a signal to workflows waiting on that event (fire-and-forget)
- `fail` - aborts the run with a message (provided by `core-wf-steps`)

`if` and `case` nodes are evaluated inline by the engine rather than dispatched as jobs, so they have no logs. Their step result records the resolved value (`if`: `{ condition, chosenBranch, value }`, `case`: `{ matched, value, fallback }`), and the run page shows the expression, value, and branch taken when you select the node. See the `workflows` agent skill for detailed control-flow examples.

### Human Tasks

A `humanTask` step asks a person: it creates a task in the [portal](/guide/portal/) (see [the API security model](/reference/api-security-model/#portal-accounts) for portal accounts) and pauses its branch until someone assigned to it answers. The answer becomes the step result: `outcome` (the chosen button), `data` (form data), `comment`, `respondedBy`, `respondedAt`, `taskId`.

```json5
"review": {
  "type": "humanTask",
  "title": "Approve invoice {{trigger.payload.number}}",
  "body": "Amount: {{steps.extract.result.amount}}",
  "assignees": { "roles": ["accounting"] },
  "outcomes": [
    { "id": "approve", "label": "Approve" },
    { "id": "reject", "label": "Reject", "requiresForm": false, "requiresComment": true }
  ],
  "form": {
    "version": 1,
    "schema": { "type": "object", "required": ["costCenter"], "properties": { "costCenter": { "type": "string" } } }
  },
  "dueIn": 86400000,
  "timeout": 172800000,
  "onTimeout": "expire"
}
```

`form` describes the fields to fill in; see [Forms](/reference/workflows/forms/) for the field types and limits. The editor edits it as a field list; **Edit as JSON** shows the notation, and a form the list cannot represent opens as JSON so nothing is lost. An outcome with `requiresForm: false` can be chosen without completing the form, and one with `requiresComment: true` needs a comment.

`title`, `body`, `context` values, assignee entries and the form's [prefilled values](/reference/workflows/forms/#prefilled-values) (`initial`) support `{{template}}` expressions. Without `outcomes`, the task offers approve / reject. `dueIn` says when the task is due, in milliseconds after it was created (up to 365 days): the portal shows it and the [assignees are reminded](#notifying-assignees), but the run keeps waiting. Keep it shorter than `timeout`: otherwise the task ends before anyone is reminded, and the editor shows a warning. Without `dueIn`, a task with a `timeout` shows the timeout as its due time. On timeout the run fails, or with `onTimeout: "expire"` it continues with `outcome: "expired"`. A task cancelled by a manager fails the run, and a run that fails or is deleted cancels its open tasks. The run page shows the task with its history and, while it is open and with `hitl:manage`, lets you cancel it.

The editor and `workflow validate` warn about assignees who do not exist, are disabled, or may not answer tasks (`hitl:respond`), about roles nobody has, and about `roles` of a portal trigger whose holders may not start portal workflows (`portal:start`). Entries with a `{{template}}` are not checked. An unknown name fails the run when it reaches the step. When the names exist but none of the assignees can answer, the task is created anyway and the run waits: the run page and `workflow wait` warn as long as that is the case, also when accounts change later or the task is reassigned.

Branch on the answer with a `case` whose `match` is `{{steps.<slug>.result.outcome}}`. The editor and `workflow validate` warn when an outcome (including `expired` with a `timeout` and `onTimeout: "expire"`) has no path in that `case` and the `case` has no `default`, since choosing it would fail the run, and when a path matches no outcome of the task. Only that exact `match` is checked; a `match` that uses the outcome in another form (a function call, text around it) gets a warning that its coverage is not checked.

### Signals

Each `waitFor` step that is reached creates a signal record for exactly that step of that run. How it can be resumed:

- **Direct delivery** reaches one specific waiting step: by run and step (`POST /ext/workflows/runs/:runId/steps/:slug/signal`) or by signal ID (`POST /ext/workflows/signals/:signalId`). Steps can hand out their own address with `{{run.id}}`, e.g. as a callback URL in an `http-request` step.
- **`emit`** reaches waiting steps that opt in with `scope: "broadcast"` (the default `instance` scope ignores `emit` entirely) and whose event matches, across runs. Narrow it down with:
  - `correlate` on both steps - a `waitFor` with a correlation key (e.g. `"{{trigger.payload.orderId}}"`, resolved when the wait is reached) only accepts an `emit` with the same key; a `waitFor` without a key accepts any `emit` of the event
  - `targetRun` on the `emit` - only waits of that run (e.g. `"{{steps.start-child.result.workflowRunId}}"`)

```json5
"await-payment": { "type": "waitFor", "event": "order.paid", "scope": "broadcast", "correlate": "{{trigger.payload.orderId}}", "timeout": 86400000 },
// in another workflow:
"payment-done": { "type": "emit", "event": "order.paid", "correlate": "{{trigger.payload.orderId}}", "payload": "{{trigger.payload}}" }
```

The payload is validated against the `waitFor` step's `inputSchema` on every delivery path; an `emit` skips waits whose schema rejects it and logs why. Timeouts survive restarts: pending ones are re-armed at boot, elapsed ones fire immediately.

### Other Step Types

`portal-message` tells the person who started the workflow from the portal something, with files if needed: see [Portal Message](/reference/step-types/portal-message/) and [Following what you sent](/guide/portal/#following-what-you-sent).

`webhook-response` answers the webhook call that started the workflow: see [Answering the Caller](/reference/workflows/webhooks/#answering-the-caller).

The deterministic step types of the Core Workflow Steps extension (`http-request`, `chunk`, `set-variables`, `noop`, `fail`, `start-workflow`) and those of optional extensions such as Data Tables are listed, with their configuration and result, under [Step Types](/reference/step-types/). `workflow step-types` lists every type available on your installation.

## Definition Schema

```json5
{
  "name": "my-workflow",           // required, kebab-case
  "description": "What it does.",  // optional
  "group": "Finance",              // optional, organizes the workflow list
  "trigger": {
    "type": "schedule",            // manual, webhook, schedule, filewatcher, portal, or an extension's type
    "ref": "daily-8am"             // only for webhook, schedule, filewatcher and extension types with refs
  },
  "steps": {                       // required: map keyed by slug, at least one step
    "step-a": { "type": "agent", "prompt": "..." },
    "step-b": { "type": "agent", "prompt": "{{steps.step-a.result}}" }
  },
  "edges": [                       // required: the execution graph
    { "from": "step-a", "to": "step-b" }
  ]
}
```

Each edge has `from` and `to` (step slugs) and an optional `branch` (only on edges leaving an `if`/`case` node). At load time the graph is validated for acyclicity, edge-reference integrity, at least one root, full connectivity, and CF-edge rules.

Definitions are stored as `.json5` files in `workflows/` within the work directory.

`group` is free text (1-64 characters, no leading or trailing spaces). The workflow list shows one collapsible section per group, sorted by name, with ungrouped workflows last; the collapsed sections are remembered per browser. While no workflow has a group, the list stays flat. In the editor, the **Group** field next to the description suggests the existing groups.

## HTTP API

### GET /ext/workflows

List all loaded workflow definitions. Each entry carries its [`approval`](#approval) (`{ state, hash, version, approvedAt }`, with `state` one of `none`, `approved`, `pending`) and `autoStart`.

### GET /ext/workflows/meta/approvals

The approval state and the switch of every loaded workflow, by name: `{ "<name>": { state, autoStart } }`. Backs `workflow list`.

### GET /ext/workflows/:name

Get a single workflow definition, with its resolved `outputSchemas` and `warnings`. `outputSchemas.builtin` holds the trigger's and each step's schema as their types provide it, ignoring hand-authored `outputSchema`s.

### GET /ext/workflows/meta/names

The names of all loaded workflows, sorted. Use it instead of `GET /ext/workflows` when you only need the names or their number: it does not analyze the definitions.

### GET /ext/workflows/meta/groups

List the distinct `group` names of all loaded workflows, sorted. The editor uses them as suggestions for the group field.

### GET /ext/workflows/meta/load-errors

Workflow files that could not be loaded, each with the reason. The workflow list shows them so a broken file does not disappear silently.

### GET /ext/workflows/meta/step-types

Every available step type: the engine's own (control flow, `agent`, and `humanTask`) and those registered by extensions. Backs `workflow step-types`.

### POST /ext/workflows/meta/validate

Validate a workflow definition (the JSON body) without storing it. Returns `{ valid, errors }`, covering the schema, the graph structure, and the config of each step against its step type. `workflow write` and `workflow validate` call it before writing.

### POST /ext/workflows/meta/analyze

Analyze an unsaved workflow definition (the JSON body) without storing it. Returns `{ valid, outputSchemas, warnings, errors, approval }`, where `outputSchemas` and `warnings` are resolved exactly as for a saved workflow. The editor calls this while you edit, so template autocomplete and template warnings follow your edits instead of the last saved version. A body that is not yet a valid definition still gets best-effort `outputSchemas`; its validation errors are listed in `errors`.

Warnings include references to unknown fields on an iterator's loop variable (`{{item.<field>}}`) when the iterated array's element schema is known.

### GET /ext/workflows/meta/tools and /meta/skills

The names of the registered agent tools and skills, sorted. The editor offers them for an agent step's `tools` and `skills`.

### GET /ext/workflows/meta/connections

List the [connections](/reference/connections/) without secrets: `{ name, type, description, capabilities, config, consumers, status, typeAvailable }` each. Backs `workflow connections`.

### GET /ext/workflows/meta/assignees

List who a `humanTask` step or a portal trigger can name, as `{ users, roles }`. Users: `{ username, displayName, roles, canAnswer, canStart }`, without disabled accounts. Roles: `{ name, description, users, canAnswer, canStart }`, where `users` counts the enabled users who have the role. Needs `workflows:manage`, unlike the other `/meta` reads; `404` while human tasks are disabled. Backs `workflow assignees`.

### GET /ext/workflows/meta/trigger-types

List the trigger types registered by extensions, sorted by type: `{ type, label, description, docs, extensionName, hasRefs, outputSchema }` each. The built-in types are not included. Backs `workflow trigger-types`.

### GET /ext/workflows/meta/triggers

The refs a trigger can pick, per trigger type: `webhook`, `schedule`, `filewatcher`, and every extension trigger type with refs. A lookup that failed yields an empty list.

### GET /ext/workflows/meta/infer-schema/:name

Infer an `outputSchema` shorthand from the newest run of a saved workflow. Query: `source=trigger`, or `source=step&slug=<slug>`. Runs whose sample is missing or not a JSON object (a text payload, an agent's string result) are skipped. Returns `{ runId, runCreatedAt, shorthand }` with the inferred types only, never the sample values. Returns 404 when no run has a usable sample and 400 for an invalid source. The editor's **Infer from last run** button uses this.

### PUT /ext/workflows/:name

Update an existing workflow definition; an unknown name answers `404`. There is no create endpoint: new workflows are `.json5` files in `<AGENT_WORK_DIR>/workflows/` (written by the agent or an editor) that the watcher loads. Saving also [approves](#approval) the definition; the switch for automatic starts stays as it is. Saving a workflow with a `portal` trigger binds its portal-started runs to the saving user.

### PATCH /ext/workflows/:name/group

Move a workflow to another group. Body: `{ "group": "<name>" }`, or `{ "group": null }` to remove it from its group. Only the `group` member of the JSON5 file changes; comments and formatting are kept. The definition is not re-validated, so a workflow with errors can still be moved, and a portal workflow's run-as binding stays as it is. The workflow list uses this for drag and drop.

### GET /ext/workflows/:name/versions

The stored versions, newest first: `{ number, createdAt, approvedAt, approvedBy, origin, current }`. `approvedAt` and `origin` are `null` for a version nobody approved (test runs). `origin` is `editor`, `file`, `restore`, or `migration` (taken over on update). `approvedBy` is a username, and `null` for callers without `workflows:manage`. `current` marks the approved version. Unapproved versions no run uses are deleted when a newer version is stored.

### GET /ext/workflows/:name/versions/:ref

The definition of one version: `{ hash, definition }`. `:ref` is a version number, or `file` for the definition in the file.

### GET /ext/workflows/:name/runs

The 20 newest runs of a workflow, newest first, also when its file is gone.

### GET /ext/workflows/:name/stored

What deleting the workflow would delete besides its file: `{ runs, activeRuns, versions }`. While `activeRuns` is above zero, deleting is refused.

### GET /ext/workflows/meta/without-file

Workflows without a usable file that still have versions or runs: `{ name, version, approved, invalidFile, runs }`. `version` is the version to restore: the approved one, else the newest, or `null` when none is stored. `invalidFile` is the invalid file, or `null` when the file is gone. A workflow with an invalid file is listed only when it has an approved version. `DELETE /ext/workflows/:name` deletes what is left of one whose file is gone.

### POST /ext/workflows/:name/approve

[Approve](#approval) the definition in the file. Body: `{ "hash": "<approval.hash>", "autoStart": true }`. `hash` names the definition you saw; if the file differs by now, the answer is `409`. `autoStart` is optional and sets the switch for automatic starts; without it, the switch stays as it is. Approving a [renamed](/guide/workflow-editor/#rename-a-workflow) workflow (`approval.renamedFrom` is set) takes over the versions, runs and switch of its earlier name. Returns `{ ok, version, autoStart }`.

This route, the next three, `PUT`, and `DELETE` need `workflows:manage` **and a signed-in user**: the tokens Palim hands to agents and workflow steps are refused, so the agent cannot approve its own changes.

### POST /ext/workflows/:name/discard

Write the approved version back to the file. Body: `{ "hash": "<approval.hash>" }`, as for approving. Answers `409` when nothing is approved.

### POST /ext/workflows/:name/restore

Go back to a version: writes it to the file and approves it. Body: `{ "version": 3, "hash": "<approval.hash>" }`. `hash` names the file you saw, and is `null` when there is no usable file. Answers `409` when the file differs by now or the version is no longer valid, and `404` for an unknown version. The group and the automatic starts stay as they are.

### PATCH /ext/workflows/:name/auto-start

Turn the [automatic starts](#automatic-starts) on or off. Body: `{ "autoStart": true }`. Turning them on answers `409` while nothing is approved.

### DELETE /ext/workflows/:name

Delete a workflow: the JSON5 file, its approval, all versions, and all runs with their jobs and logs. Answers `409` while a run is active or one of its jobs is still queued or running. Needs a signed-in user, like approving.

### POST /ext/workflows/run/:name

Trigger a manual workflow run. An optional JSON body becomes the trigger payload. Runs the approved version and answers `409` when there is none. With `?workingCopy=true` it runs the file instead, as a [test run](#test-runs) unless the file is approved. That needs `workflows:manage`; without it, the approved version runs and the answer carries `insteadOfFile: true`, or `409` when there is none. Returns the run ID and per-step job IDs.

### GET /ext/workflows/runs

The status of every stored run, of all workflows, in one list (`{ runId, status }` each). The job list uses it for the run badges.

### GET /ext/workflows/runs/:runId

Get run status with per-step states. `version` is the number of the definition version it executes (`null` for runs from before versions were stored). `definition` holds the `steps` and `edges` the run executes, as they were when it started (see [Editing a workflow while it runs](#editing-a-workflow-while-it-runs)). `if`/`case` steps carry an `evaluation` (expression, resolved value, branch), and a step that failed without a job (e.g. a `case` with no matching path) carries the failure reason as `error`. A failed run carries `failureReason`. A `humanTask` step carries its task as `humanTask` (in a loop, that of the latest pass) with its `status` and `history` (who viewed, answered, reassigned or cancelled it, and when; comment and form data are part of the step result only), where `answerable` is `false` when none of the assignees can answer it right now. With `?include=results`, each step that produced a result carries it as `result` and the run carries its `triggerPayload` (`null` for none), but only when the caller started the run or is an admin (results can hold resolved secrets). Everyone else gets statuses only and `resultsHidden: true`.

### GET /ext/workflows/runs/:runId/logs

Get per-step execution logs for a run, in run order. Steps that ran as jobs carry their job logs. Steps that ran inline in the coordinator (`humanTask`, `waitFor`, `if`/`case`, dead branches) are listed with their run status; a `humanTask` step carries the history of its tasks, an inline failure carries the run's failure reason as a log line, and `if`/`case` steps carry their decision.

### POST /ext/workflows/runs/:runId/steps/:slug/signal

Deliver a signal to the waiting `waitFor` step `:slug` of a run. The JSON body becomes the step result (validated against the step's `inputSchema` if present). Answers `404` for an unknown run, `409` if the step is not waiting (already delivered, timed out, or the run ended), and `422` for an invalid payload.

### POST /ext/workflows/signals/:signalId

Deliver a signal by its ID (`waitSignalId` of a waiting step in `GET /ext/workflows/runs/:runId`). Same body and status codes as above. Direct delivery checks that the run is active and claims the signal atomically, so a signal is delivered at most once.

### POST /ext/workflows/runs/:runId/rerun

Start a fresh run of a finished (completed or failed) run's workflow, in its approved version (a [test run](#test-runs) runs the file again, which needs `workflows:manage`), with the same trigger payload. The original run is left untouched. Answers `202` with the new `workflowRunId`.

### POST /ext/workflows/runs/:runId/cancel

Cancel a running run, or one waiting on a signal or a human task. The run ends `failed` with the failure reason `Cancelled by <user>`. Steps it interrupts end `failed` too (a running step once its job has stopped, a step waiting on a signal at once); steps that never started are marked dead. Steps that are still queued or running are cancelled with the same reason: their jobs end `failed` and stay in the job queue. Waiting signals are withdrawn, their timeouts cleared, and open human tasks cancelled. The run and its jobs are kept; delete them with `DELETE`. Answers `404` for an unknown run and `409` for a run that has already ended.

### DELETE /ext/workflows/runs/:runId

Delete a finished (completed or failed) run with all its jobs and their logs. Answers `409` while the run is active (cancel it first) or while one of its jobs is still queued or running, e.g. a cancelled step that has not stopped yet, and `404` for an unknown run.

A run is the unit for deleting and retrying: its step jobs cannot be deleted or retried on their own (`DELETE /api/jobs/:id` and `POST /api/jobs/:id/retry` answer `409`). A finished (completed or failed) run is started again with the same trigger payload with `POST /ext/workflows/runs/:runId/rerun`; the original run stays unchanged.

## Agent Skill

The extension provides a `workflows` skill whose sandbox `workflow` command
manages definitions and runs, plus the `workflow-writing` skill on authoring and
the `workflow-crystallize` skill on [turning a chat task into a workflow](#from-chat-to-workflow),
and the `workflow-design` skill on [designing a new workflow with the user](#designing-a-workflow-in-chat). Run `workflow <command> --help` for per-subcommand
details.

Definition management (operates on `.json5` files in the workflows directory):

- `workflow list` - List all workflow definitions, with a note on those that are not approved, have a change that is not approved, or have automatic starts off
- `workflow step-types ["<type>"] [--search "<keywords>"]` - List all step types (engine and extensions), show one type's fields, examples, and behavior, or search them
- `workflow assignees` - List the users and roles a `humanTask` step or a portal trigger can name, and whether they can answer tasks or start portal workflows (needs `workflows:manage`)
- `workflow connections [--capability <c>]` - List the connections a step can name (name, type, capabilities, status, base URL, consumers; no secrets)
- `workflow trigger-types ["<type>"]` - List the trigger types extensions add, or show one type's payload fields, refs, and docs
- `workflow read "<name>"` - Display the full JSON5 content of a workflow
- `workflow write "<name>" "<content>"` - Create or overwrite a workflow JSON5 file. Validates schema, DAG structure, and templates before writing; a parse, schema, or DAG error aborts the write. What it writes runs only once a user [approves](#approval) it. `--file "<path>"` reads the content from a file in the work directory instead of the argument.
- `workflow outline "<name>"` - Show the steps in execution order, where each leads (per branch for `if` and `case`), human task details, and the warnings, without changing anything
- `workflow validate "<name>"` - Validate an existing workflow file against the schema, DAG rules, and template expressions without changing it
- `workflow rename "<name>" "<new-name>"` - Rename a workflow; its versions and runs move along once the new name is [approved](/guide/workflow-editor/#rename-a-workflow)
- `workflow delete "<name>"` - Delete a workflow JSON5 file

Incremental edits (one change per command; everything else is kept):

- `workflow set-step "<name>" "<slug>" "<json5>" [--after "<slug>"] [--branch "<key>"]` - Create or replace one step. `--after` also adds the edge from that step, with `--branch` when it is an `if`, `case`, or `iterator`; `--file "<path>"` reads the step from a file instead of the argument.
- `workflow remove-step "<name>" "<slug>"` - Remove a step and every edge from or to it
- `workflow add-edge "<name>" "<from>" "<to>" [--branch "<key>"]` - Add an edge
- `workflow remove-edge "<name>" "<from>" "<to>" [--branch "<key>"]` - Remove the edge (only the one with that branch, when given)
- `workflow set-meta "<name>" "<json5>"` - Set `description`, `group`, or `trigger` (shallow merge; `null` removes `description` or `group`)
- `workflow add-loop "<name>" "<slug>" --over "<list>" [--as "<alias>"] --from "<first>" --to "<last>"` - Wrap the steps from `--from` to `--to` in an iterator `<slug>` over `--over` and its aggregator `<slug>-done`: edges into the first step now enter the iterator, edges out of the last step now leave the aggregator. Afterwards it names the body steps that still read the whole list and the steps after the loop that read a body step. It refuses a body with edges to or from outside it, and a body already inside a loop

Each editing command validates the result like `write` and writes nothing when it is invalid; the error says what to change first. On success it prints the outline, with a note when a step lost its last incoming edge and now runs at the start of every run. To rename a `case` path, add the new path next to the old one, move the edge with `add-edge` and `remove-edge`, then drop the old path. The change takes effect once a user approves it.

Run management (talks to the HTTP API):

- `workflow trigger "<name>" ["<payload>"]` - Run the workflow file, as a [test run](#test-runs) while it is not approved, with an optional JSON payload, which becomes `{{trigger.payload}}`. The payload must be valid JSON.
- `workflow runs "<name>"` - List recent runs for a workflow
- `workflow logs "<run-id>"` - Show per-step execution details and logs for a run
- `workflow wait "<run-id>" [--timeout <seconds>]` - Wait until a run completes, fails, or waits for a signal or human task, then show its logs (default timeout 300 s, at most 1800 s)
- `workflow cancel "<run-id>"` - Cancel all steps of a running workflow by its run ID

Here `<name>` is the workflow filename without the `.json5` extension.

Both `write` and `validate` report template warnings (for example an unknown
secret reference) without failing, so a workflow can be saved and refined
iteratively.

## Template Expressions

Agent step prompts and the template-aware config fields of custom step types are
resolved through `{{...}}` expressions before the step runs.

### References

Plain references pull a value from a named namespace:

- `{{trigger.payload}}` / `{{trigger.payload.<path>}}` - the trigger event payload (webhook body, file path, etc.) or a dot-path into it
- `{{steps.<slug>.result}}` / `{{steps.<slug>.result.<path>}}` - the result of any completed step (resolved from the run store, so any ancestor works, not just the direct predecessor)
- `{{steps.<slug>.config}}` / `{{steps.<slug>.config.<path>}}` - the raw config of any step in the workflow
- `{{secret.KEY}}` - a secret from the vault, resolved with the `workflow:<name>` identity (ACL-checked). `if`, `case`, `iterator`, `waitFor`, and `humanTask` steps cannot use secrets, because their values are visible in the run, the log, or the task: a workflow that tries is refused
- `{{var.KEY}}` - a plaintext global variable (no ACL, no decryption)
- `{{env.VAR}}` - an environment variable, restricted to the allowlist (see below)
- `{{run.id}}`, `{{run.workflow}}`, `{{run.createdBy}}`, `{{run.baseUrl}}`, `{{run.url}}` - current run metadata; `baseUrl` uses `WEB_PUBLIC_URL` when set

`{{env.<VAR>}}` is read from the process environment as is: built-in defaults (e.g. `WEB_SCHEME` = `http`) don't apply, and an unset variable resolves to an empty string with a warning. For links into the UI, use `{{run.baseUrl}}`, and `{{run.url}}` for the current run. To link to another run, combine the base URL with its workflow name and run ID, e.g. `{{run.baseUrl}}/#/workflows/{{trigger.payload.workflow.workflowName}}/runs/{{trigger.payload.workflow.workflowRunId}}`.

In the editor, typing `{{` in a field opens autocomplete (Ctrl+Space reopens it). To browse instead, open **Available data** from the step panel header (or press Ctrl+Shift+Space in a field): a panel beside the step lists the trigger payload, the results of the steps that run before this one, the loop variable inside an iterator, global variables, secrets, env variables, run fields, and functions. Clicking an entry inserts it at the cursor of the field you were editing. Once switched on, the panel stays on (also across reloads), but it only shows while you are editing a field with expression support.

Inside an iterator body you also get `{{<alias>}}` for the current element and
`{{itemIndex}}` for its zero-based position. A field the current element does not
have (`{{<alias>.<field>}}`) is empty and leaves a `Template notice` in the step's
log. The step does not fail, because elements may leave out optional fields.

Steps without a job of their own (`if`, `case`, `iterator`, `waitFor`, `humanTask`)
treat such a field like this:

- An `if` counts it as missing, so every operator is false.
- The `correlate` of a `waitFor` and the assignees of a `humanTask` need a value: the step fails.
- Everywhere else it is empty, and the notice is in the server log.

### Expressions: calculations and functions

Anything inside `{{...}}` that is not a plain dot-path is an expression. A safe
evaluator handles it, with JavaScript-like syntax: arithmetic (`+ - * / % **`),
comparisons (`== != < <= > >=`), `&& || !`, the ternary `a ? b : c`, `??`,
string and number literals, and function calls. This lets you calculate and
transform values inline instead of adding a step:

```json5
{
  // 6 when count is 5
  "prompt": "Next number: {{ steps.vars.result.count + 1 }}",
  // Strip a data-URI prefix and decode the base64 payload
  "body": "{{ base64Decode(stripDataUri(trigger.payload.dataUrl)) }}",
  "label": "{{ steps.check.result.errors > 0 ? 'failed' : 'ok' }}",
}
```

Only the part inside the braces is evaluated. Text outside stays literal:

| Field (count = 5)                     | Result  |
| ------------------------------------- | ------- |
| `{{steps.vars.result.count}} + 1`     | `5 + 1` |
| `{{steps.vars.result.count + 1}}`     | `6`     |
| `{{steps.vars.result.count + 1}} + 1` | `6 + 1` |

Things to watch:

- **Hyphens belong to paths.** `{{steps.fetch-mails.result}}` is a path. To
  subtract, put spaces around the operator: `{{ a - b }}`.
- **Text values concatenate.** Global variables are always text, and payload
  fields often are, so `{{ var.counter + 1 }}` gives `411` for `"41"`. Convert
  first: `{{ num(var.counter) + 1 }}` gives `42`.
- **Missing values.** Arithmetic on a missing value yields `NaN`, which is
  inserted as is, and a warning is logged. Use `??` for a fallback:
  `{{ (steps.vars.result.count ?? 0) + 1 }}`.
- **Assignments are not expressions.** Compare with `==`. Operators that
  change a value (`=`, `+=`, `++`, `--`, `delete`) are rejected: the editor
  warns about them, and at run time the template stays unresolved. To update a value, for example a counter
  in an iterator body, use a `set-variables` step with type `number` and the
  value `{{ steps.<slug>.result.count + 1 }}`. Inside the step, a
  self-reference resolves to the variable's current value (zero on the first
  pass).
- **Prefer functions to methods.** Methods such as `list.sort()` work on a copy,
  so the step result stays as it is. `list.sort()` compares numbers as text,
  though: `[10, 9, 1]` becomes `[1, 10, 9]`. The function `sort(list)` gives
  `[1, 9, 10]`.

Expressions can call built-in functions for math, text, lists, logic, JSON and encoding, and dates. See [Template Functions](/reference/workflows/template-functions/) for the full list.

### Sandbox and security boundary

The evaluator runs against a restricted, null-prototype scope, so escapes through
`constructor`, `prototype`, `__proto__`, or `__dunder__` keys are rejected and the
expression is left literal with a warning.

`secret` and `env` are deliberately **not** reachable from expressions (an
expression that uses them is left literal with a warning). They are resolved only by their own dedicated references above, so
attacker-controlled data flowing through a step result cannot exfiltrate a secret
or a non-allowlisted env var by wrapping it in an expression. The `env` reference
itself is limited to a fixed allowlist; extend it with the
`WORKFLOW_ENV_ALLOWLIST` environment variable (comma-separated names).

Unresolvable or unrecognized expressions are left in place literally and a
warning is recorded in the run logs, rather than failing the step.

## Portal triggers and human tasks

A `portal` trigger offers a workflow to portal users with `portal:start`. They
fill in its form, for example with photos, and send it:

```json5
"trigger": {
  "type": "portal",
  "portal": {
    "title": "Submit receipts",            // default: the workflow name
    "description": "Photos of the receipts", // default: the workflow description
    "roles": ["uploaders"],                // default: everyone with portal:start
    "form": {
      "version": 1,
      "schema": {
        "type": "object",
        "required": ["receipts"],
        "properties": {
          "receipts": {
            "type": "array",
            "title": "Receipts",
            "items": { "type": "object", "format": "file", "accept": "image/*,application/pdf" }
          },
          "note": { "type": "string", "title": "Note" }
        }
      }
    }
  }
}
```

`form` is a [form](/reference/workflows/forms/), like that of a human task. In the
workflow editor you build it as a field list (name, type, required, label, help
text, default, options, file limits); **Edit as JSON** shows the notation.

The run gets:

| Path                          | Value                                                                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `trigger.payload.data`        | The form fields; empty optional fields are `null`, an empty list is `[]`. [Files](/reference/workflows/forms/#files) are `{ path, name, mimeType, size }` |
| `trigger.payload.submittedBy` | `{ id, username, displayName }` of the portal user                                                                                           |
| `trigger.payload.submittedAt` | ISO timestamp                                                                                                                                |

For example, an iterator over `{{trigger.payload.data.receipts}}` can convert each photo with an agent step (converter skill).

A portal run acts like every other run: its steps do what the approved workflow
says, not what the portal user may do. A `humanTask` step
creates a portal task and resumes with the answer, or follows its configured
timeout behavior. See [Portal](/guide/portal/) for accounts and the portal itself, and
[Portal API](/reference/api-security-model/#portal-api) for its routes.

See [Human Tasks](#human-tasks) for the step itself.

### Notifying assignees

A `humanTask` step notifies everyone it is assigned to through the channel of
their account, e.g. by [e-mail](/extensions/email/): when the task is created,
reassigned to them, or still open at its `dueIn`. No step or workflow is needed
for it. `"notify": false` turns it off for a step. See
[Notifying people about their tasks](/guide/portal/#notifying-people-about-their-tasks)
for the setup.

### Posting tasks elsewhere

To tell someone else than the assignees, such as a team channel or another
system, build a workflow that starts on a trigger type Palim fires for human
tasks. One workflow covers the tasks of all others, whatever their `notify`:

- [`human-task`](/reference/trigger-types/human-task/) fires for every new task.
- [`human-task-due`](/reference/trigger-types/human-task-due/) fires once when a
  task is still open at its due time (`dueIn` of the step).

Both have the same payload: the task's title, priority, due time, assignees, the
workflow it comes from, and `url`, a direct link to the task in the portal. The
link needs [`PORTAL_PUBLIC_URL`](/guide/portal/#tell-palim-the-portals-address)
and is empty without it.

This workflow posts tasks with high priority to a shared ntfy topic:

```json5
{
  name: "post-urgent-tasks",
  trigger: { type: "human-task" },
  steps: {
    urgent: { type: "if", condition: { ref: "{{trigger.payload.priority}}", eq: "high" } },
    notify: {
      type: "notify-ntfy",
      topic: "on-call",
      title: "{{trigger.payload.title}}",
      message: "A task from {{trigger.payload.workflow.workflowName}} is waiting in the portal.",
      click: "{{trigger.payload.url}}",
    },
  },
  edges: [{ from: "urgent", to: "notify", branch: "then" }],
}
```

Tasks of workflows that start on one of these two triggers don't fire them, so a
notification workflow with a human task can't start itself. Reassigning a task
doesn't fire `human-task` again.

## Design warnings

Besides template and config errors, the editor and every `workflow` command that writes or validates show five advisory warnings about shapes that validate and run, but break on real data:

- **Whole list in a prompt.** An `agent` step's prompt contains a bare `{{steps.<slug>.result.<path>}}` that resolves to a list of objects (for example the messages of `imap-fetch`). It works with three items and overflows the model's context with fifty. Put the step inside an `iterator` over that list and read one item with `{{item.<field>}}`. Keep it only when the step must see all items at once, such as one summary of all. A placeholder wrapped in a function (`{{toJson(...)}}`) and an aggregator's `results` do not warn.
- **Free text read as data.** An `agent` step has no `outputSchema`, but another step reads a field of its result: `{{steps.<agent>.result.<field>}}`, or through the aggregator of its loop (`{{steps.<aggregator>.result.results.<n>.<agent>.<field>}}`). Without a schema the result is the model's text, so the field does not exist. Add an `outputSchema`. Passing the bare `{{steps.<agent>.result}}` to a notification or another prompt is fine and does not warn.
- **Loop step read after the loop.** A step after an `iterator`'s aggregator reads the result of a step inside the loop body, e.g. `{{steps.classify.result.label}}`. Body results are kept from pass to pass, so this gets the last pass's result only. Move the step into the loop, or read the results of all passes with `{{steps.<aggregator>.result.results}}`. `workflow add-loop` lists such steps after it wraps a body.
- **Undeclared config key.** A step sets a key, at any depth, that its step type's config schema does not declare (for example `search: { unseen: true }` where the field is `seen`). Most step types reject unknown keys outright; this warning covers nested objects whose schema does not say so, where the handler would ignore the key without a word. Objects that set `additionalProperties` or `patternProperties` are left open on purpose and are not checked.
- **Skill command without its skill.** An `agent` step's prompt runs a command that a skill provides, but the step does not list that skill in `skills`: for example `curl -s "https://..."` without `"skills": ["web-fetch"]`. A step has only the commands of its own skills (the chat has all of them), so the command does not exist when the step runs, and the agent often reports that instead of failing the step. Add the skill. A command counts where it reads as one: in inline code, after a shell operator (`|`, `&&`, `;`, `$(`), or at the start of a line followed by an option, a quote, a path or a URL.

## Hot Reload

The `workflows/` directory is watched for changes. Adding, modifying, or deleting a `.json5` file automatically reloads all definitions without restart.
