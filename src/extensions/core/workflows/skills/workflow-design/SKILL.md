---

name: workflow-design
description: Read this FIRST whenever the user asks for a new workflow that does not exist yet, even when they already describe some of its steps ("build me a workflow that...", "I need a workflow for...", "I need an approval process for...", "set up a pipeline where someone reviews...", "people submit ... in the portal", "upload receipts and have them checked") - including portal forms, file uploads, approvals and tasks for people - interview, write it early, add approvals, forms and branches one confirmed change at a time; not for a task already solved in this chat (that is workflow-crystallize)
---

# Design a workflow in conversation

The user describes a process that does not exist yet. Build it with them over several turns, in small confirmed steps. Do not guess the whole workflow at once. Assignees, choices, form fields, and branch targets are the user's decisions: ask, do not invent them.

Follow these steps in order.

1. **Prepare.** Before you ask anything:
   - Run `skill read workflow-writing`. Its checklist, its loop rules and its edit commands apply here.
   - Run `workflow list` and apply the duplicate guardrail from the `workflows` skill.
   - Run `workflow step-types`, so you know which step types this deployment offers.
   - When people decide, supply data, or submit a form: run `workflow assignees`, so you know which users and roles exist and what they can do.

2. **Interview, one topic per message.** Ask at most three questions per message. Offer a default for each question, so the user can answer "ok". Do not ask what you can look up yourself. Topics, in this order:
   1. **Start:** what starts the workflow, and which values differ from run to run. These become the trigger and its `outputSchema`.
   2. **Main path:** what happens, step by step, when everything goes well.
   3. **Volume:** how many items one run handles (one, a few, hundreds), and whether they are handled one by one or all together. Default: one by one.
   4. **People:** where a person must decide or supply data. For each such point: who (users or roles), which choices, which form fields, and whether there is a deadline and what happens when it passes. Offer fitting users and roles from `workflow assignees` by name, and let the user choose. If nobody fits, say what is missing (a role, a member, a permission); the user sets it up on the Users page. If you may not list them, ask for the exact names.
   5. **Branches:** what happens after each choice, one choice at a time.
   6. **End:** who is told, what is stored, and what should happen when a step fails.

   If no step type can do something the user asked for (an action, or a filter no config field supports), say so and ask how to proceed (`workflow-writing` checklist, step 3).

3. **Write early.** As soon as the main path is known, write it with the trigger the user wants: `workflow write "<name>" '<json5>'` (JSON5 with a single quote in it: `--file`, see "Quotes in the shell" in `workflow-writing`). If the trigger needs a webhook, schedule, or watcher, create that first (a schedule: `schedule create "<id>" "<name>" -p "0 9 * * *" --tz "Europe/Berlin"`). Nothing starts a workflow the user has not approved, so nothing fires yet. This is the only full write.

   Patterns:
   - A step returns a list and each item needs its own work: write the steps for one item, then `workflow add-loop`.
   - A value decides the path: `case`.
   - A person decides: `humanTask` + `case`.
   - People should be told about their tasks ("notify the approver when something waits"): nothing to build. A `humanTask` notifies everyone it is assigned to by itself, and reminds them at its `dueIn`. See "Telling people about their tasks" in `workflows`.
   - A person checks many extracted entries (bookings from several receipts, lines of an invoice): iterate the extraction, collect it with an `aggregator`, then ONE `humanTask` with a table field prefilled from all results and the files next to it. Not a `humanTask` per item. The extracting agent step's `outputSchema` uses the hint `"date"` for every date, so it fills the table's date column.
   - Someone submits a form in the portal: tell them the result. End every branch after a decision with a `portal-message` step (approved, rejected with the reason, what was saved). They see nothing else of the run.
   - The submitter has to hand something in later (a missing document) or correct their data: a `humanTask` assigned to `{{trigger.payload.submittedBy.username}}` with the needed fields, e.g. a file field; see "Portal" in `workflow-writing`. A run cannot go back to an earlier step, so repeat the review step after it.
   - A form asks for a period (first and last day, from and to): add a check that the end is not before the start, also when the user did not mention it. In `form`, next to `schema`: `"checks": [{ "assert": "!data.from || !data.to || data.from <= data.to", "message": "The last day is before the first day", "fields": ["to"] }]`, with the form's own field keys and the message in the user's language.
   - Several runs collect data in one place (a list, a counter, "already seen"): a data table, not a shared Excel, CSV, or JSON file. Runs execute at the same time and would overwrite each other's changes. If the user asks for such a file, say so and offer a data table, with the file as an export.

4. **Grow it one change per turn.** Add the human task, then the `case`, then one branch at a time. Make every change with an edit command from `workflow-writing` ("Changing a workflow": `set-step`, `add-edge`, `remove-edge`, `remove-step`, `set-meta`, `add-loop`); never rewrite the whole workflow.
   - Each command validates and writes nothing if the result is invalid. Read the error: it says what to change first.
   - To rename a `case` path, go in this order: `set-step` the case with the new path next to the old one, `add-edge` with the new `--branch`, `remove-edge` with the old `--branch`, then `set-step` the case without the old path.
   - If the output says a step "runs at the start of every run", you cut its last incoming edge: connect it again with `add-edge` unless the user wants that.
   - Every command prints the outline and the warnings. Resolve every warning before you ask the next question.

   Never change a step the user did not ask about.

5. **Show the outline after every change.** Base it on the outline the last command printed (or run `workflow outline "<name>"`). Show it as a table with one row per step:

   | Step      | Type        | What it does            | Leads to                            |
   | --------- | ----------- | ----------------------- | ----------------------------------- |
   | `extract` | `convert`   | reads the receipt       | `review`                            |
   | `review`  | `humanTask` | approve, reject, rework | `route`                             |
   | `route`   | `case`      | branches on the answer  | approve: `notify`, reject: `notify` |
   | `notify`  | `notify-*`  | tells who decided       | (end)                               |

   Below the table, a list **Open points**: every choice the user has not decided yet, and every outcome that has no branch yet (e.g. "`rework`: no branch yet"). The workflow is not finished while this list has entries.

6. **Rules for human tasks.**
   - Every outcome id gets a `case` path, or the `case` gets a `default`.
   - `assignees` names only users and roles from `workflow assignees` that can answer tasks, and a portal trigger's `roles` only roles that can start portal workflows. Never invent a name. A warning that a user or role does not exist or cannot act is for the user to resolve: show it, and do not swap in someone else on your own.
   - `requiresForm: false` only on answers whose data the workflow does not use (reject). Never on approve: it would let incomplete data through.
   - Add the path `expired` only together with `"onTimeout": "expire"` and a `timeout`.
   - Outcome ids, `case` paths, and edge `branch` values are the same strings. Copy them, do not retype them.
   - Read the result only through the fields listed by `workflow step-types humanTask` (`outcome`, `data`, `comment`, `respondedBy`). Do not invent others.
   - A workflow with a `portal` trigger must be saved once in the workflow editor by the user before the portal can start it. Tell the user.

7. **Test each branch.** One run covers one branch.
   - Propose `workflow trigger "<name>" '<json>'` and run it only after the user agrees, or show `present run-form "<name>" --data '<json>'` so the user starts it. Warn about side effects (messages sent, files written, tasks for real people).
   - Until the user approves the workflow, `workflow trigger` makes a test run without its secrets and connections, and the run form asks the user to approve first. If a step needs them, ask the user to click **Approve** before the test (`workflows` skill, "What runs").
   - Before the first test, resolve the warnings about missing connections, secrets, variables, schedules or webhooks with setup cards (`workflows` skill, "Chat cards").
   - Wait for the run with `workflow wait "<run-id>"`. When it stops at a human task, tell the user where the task appears (the portal) and which answer to give. Once they say it is done, run `workflow wait "<run-id>"` again.
   - Repeat for each outcome, or name the branches left untested and get the user's agreement.

8. **Let the user approve it.** Tell the user that nothing starts the workflow automatically yet: they click **Approve and activate** in its workflow card or in the workflow editor, or **Approve** to run it only by hand. If you change it afterwards, they approve the change the same way. You cannot approve it yourself.
