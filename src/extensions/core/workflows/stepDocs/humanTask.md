Creates a task for people in the portal and pauses its own branch until one of them answers (approve/reject, pick an option, fill in a form). The answer becomes the step result. Use it for approvals and for data only a person can provide. Like `waitFor`, it blocks only its own successors.

```json5
"review": {
  "type": "humanTask",
  // Title and description shown in the portal ({{template}} expressions allowed).
  // The body is Markdown; each line break is kept, so write one value per line.
  "title": "Approve invoice {{trigger.payload.number}}",
  "body": "Amount: {{steps.extract.result.amount}}\nVendor: {{steps.extract.result.vendor}}",
  // Who may answer: usernames and/or role names (at least one)
  "assignees": { "roles": ["accounting"], "users": ["joe"] },
  // Optional answer buttons (default: approve / reject). requiresForm: false = the form may stay
  // incomplete for this answer: only for answers whose data is not used (reject, never approve);
  // requiresComment: true = this answer needs a comment
  "outcomes": [
    { "id": "approve", "label": "Approve", "style": "primary" },
    { "id": "reject", "label": "Reject", "style": "danger", "requiresForm": false, "requiresComment": true },
  ],
  // Optional form to fill in (field types below)
  "form": {
    "version": 1,
    "schema": {
      "type": "object",
      "required": ["costCenter"],
      "properties": {
        "costCenter": { "type": "string", "title": "Cost center" },
        "tags": { "type": "array", "title": "Tags", "items": { "enum": ["travel", "food"] } },
        "reason": { "type": "string", "title": "Reason" },
      },
    },
    // Optional prefilled values by field key; templates are resolved when the task is created
    "initial": { "costCenter": "{{steps.extract.result.costCenter}}" },
    // Optional rules (expressions, NOT templates): here the reason is required only when rejecting
    "rules": { "reason": { "required": "outcome == 'reject'" } },
    // Optional layout: the receipt next to the fields (fields left out follow below)
    "layout": [
      { "type": "columns", "widths": [1, 1], "items": [
        [{ "type": "files", "title": "Receipt", "files": "{{trigger.payload.data.receipt}}" }],
        ["costCenter", "tags"],
      ] },
    ],
  },
  // Optional: comment required, priority (low | normal | high), extra key/value context
  "requireComment": false,
  "priority": "high",
  "context": { "Vendor": "{{trigger.payload.vendor}}" },
  // Optional: false = do not notify the assignees (default true)
  "notify": true,
  // Optional due time in ms after creation (1 second to 365 days), shorter than the timeout. The portal shows it and
  // the assignees are reminded if the task is still open; the run keeps waiting
  "dueIn": 86400000,
  // Optional timeout in ms (1 second to 7 days); onTimeout: "fail" (default) or "expire"
  "timeout": 172800000,
  "onTimeout": "expire",
}
```

Field types of a form: `string` (with `multiline: true`, or `format`: `date`, `date-time`, `email`, `uri`), `number`, `integer`, `boolean`, a choice (`enum`, or `anyOf` of `const` + `title`), a multiple choice (`array` whose `items` are a choice), a file (`{ "type": "object", "format": "file", "accept": "image/*", "maxSizeMb": 10 }`; both limits optional), several files (`array` whose `items` are a file, `maxItems` default 20), and a table (`{ "type": "array", "items": { "type": "object", "required": ["amount"], "properties": { "date": { "type": "string", "format": "date" }, "amount": { "type": "number" } } } }`; columns are single values: text, number, boolean, or a choice; at most 30 columns and 500 rows). A column with `"readOnly": true` is shown but cannot be edited, one with `"hidden": true` is not shown; both keep the value of the prefilled row and are part of the answer, and the server refuses changed ones (the browser still gets hidden values, so put nothing confidential there). They cannot be in `required` or have rules; in rows people add they are empty, so set `"addRows": false` when every row needs them. Column names may start with `_`. **Pick rows of a data table:** prefill the table with the rows of a `datatable-query` step, with `"_id": { "type": "integer", "hidden": true }`, read-only columns for what the person sees, and a yes/no column to tick; then iterate the ticked rows and match `_id` in `datatable-update`. File fields and tables have no `default`. `initial` prefills fields, e.g. with what an agent extracted, so the person only corrects it: the text a template yields is converted to the field's type (`"12,50"` becomes 12.5, a JSON list a multiple choice or the rows of a table, cell by cell); a value that does not fit leaves the field (or the cell) empty and is shown next to it instead of failing the step. `secret` and `env` are not allowed in `initial`. To prefill a list from several results, combine `pluck` and `flatten`: `{{flatten(pluck(steps.all.result.results, "rows"))}}`. Limits: `minLength`, `maxLength`, `pattern`, `minimum`, `maximum`, `multipleOf`, `minItems`, `maxItems`. Nested objects and tables inside tables are not supported; `workflow validate` reports them. **Recognize, correct, approve:** to let a person check many extracted entries (e.g. the bookings of several receipts), use ONE humanTask with a table field prefilled from all results, not a humanTask inside an iterator.

`rules` make the form react, keyed by field (a table column: `"<table>[].<column>"`): `visible` (shown only while true; a hidden field's value is dropped), `required` (required while true), `value` (computed, cannot be edited; not for file fields and tables). `checks: [{ "assert", "message", "fields": [...] }]` refuse the answer while `assert` is false. Rules are expressions WITHOUT `{{ }}`: `data.<field>`, `row.<column>` in column rules, `outcome` (the answer id) only in `required` and `checks`; operators `== != < <= > >= && || ! ?? + - * / % ? :`, lists, and template functions by name, e.g. `{ "total": { "value": "round(sum(data.bookings, 'amount'), 2)" }, "costCenter": { "visible": "data.total > 500", "required": "data.total > 500" } }`. Write `==` to compare (`=` is an error), and no arrow functions or method calls (`sum(data.rows, 'x')`, not `data.rows.map(...)`). Values from the run go into `initial`, not into rules. Rules must not depend on each other in a circle. `group`, `markdown`, `notice`, `files`, and `table` blocks may have `"visible"` too.

`layout` arranges the form without changing the answer. Entries: a field key, `{ "type": "field", "key", "addRows": false, "removeRows": false }` (the options keep the rows of a table fixed; both default true), `{ "type": "group", "title", "items": [...] }`, `{ "type": "columns", "widths": [1, 2], "items": [[...], [...]] }` (2 or 3 columns), `{ "type": "markdown", "text" }`, `{ "type": "notice", "tone": "info" | "warning" | "error", "text" }`, `{ "type": "files", "title", "files" }`, and `{ "type": "table", "title", "rows", "columns": ["key", { "key", "title" }] }` (read-only). Each field may be placed once; fields left out are shown after the layout. `files` takes a path relative to the work directory, a file object from a file field (`{{trigger.payload.data.receipt}}`), or a list of them; a missing file fails the step. Show the files a person checks next to the fields they correct, instead of only naming them in `body`. `rows` takes a list of objects, e.g. `{{steps.parse.result.data}}`. Texts may use templates; `secret` and `env` are not allowed.

The step result (`{{steps.review.result.*}}`):

- `outcome` - the chosen outcome id, or `"expired"` when the task timed out with `onTimeout: "expire"`
- `data` - the form data (null without a form). Every declared field is present: empty fields are null, an empty multiple choice, file list, or table is `[]`; each table row has exactly its columns. A file is `{ path, name, mimeType, size }` with `path` relative to WORK_DIR; to process each of several files, use an `iterator` over `{{steps.review.result.data.<field>}}`
- `comment` - the comment (null if none)
- `respondedBy` - `{ id, username, displayName }` of the person who answered (null when expired)
- `respondedAt`, `taskId`

Branch on the answer with a `case` step: `{ "type": "case", "match": "{{steps.review.result.outcome}}", "paths": ["approve", "reject", "expired"] }`, with edges `branch: "approve"`, `"reject"`, and `"expired"` (the last one only with a `timeout` and `onTimeout: "expire"`). `workflow validate` reports outcomes that have no path in such a `case` (unless it has a `default`).

Behavior:

- The task is answered in the portal only; the signal routes reject it.
- If a manager cancels the task, or the timeout passes without `onTimeout: "expire"`, the run fails.
- If the run fails or is deleted, its open tasks are cancelled.
- Everyone the task is assigned to is notified through the channel of their account (e.g. e-mail) when it is created, reassigned to them, or reaches its `dueIn`, as soon as an administrator has set up a channel (`workflow assignees` says so). Do not add a notification step for them. `"notify": false` turns it off for this step.
- To post tasks to a shared channel or another system, use a workflow with the trigger `human-task` (or `human-task-due`), see `workflow trigger-types human-task`.
- `workflow assignees` lists the users and roles to choose from and who of them can answer tasks. `workflow validate` warns about assignees who do not exist, are disabled, or may not answer. Unknown users or roles fail the run when the step is reached; when nobody assigned can answer, the task stays open until someone with `hitl:manage` answers or reassigns it, and the run page and `workflow wait` warn about it.
