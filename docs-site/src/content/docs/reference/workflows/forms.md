---
title: Forms
description: The format of portal forms, with every field type, its options, and how answers are checked.
---

:::caution[Experimental feature]
Forms belong to the portal and human tasks, which are experimental and require
`HITL_ENABLED=true`.
:::

A form describes what a person fills in. The same format is used in two places:

- `form` of a [Human Task step](/reference/workflows/definitions/#human-tasks)
- `form` of a [portal trigger](/reference/workflows/definitions/#portal-triggers-and-human-tasks)

In the workflow editor you build a form as a list of fields. **Edit as JSON**
shows the notation described here.

## Structure

```json5
"form": {
  "version": 1,
  "schema": {
    "type": "object",
    "required": ["amount"],
    "properties": {
      "amount": { "type": "number", "title": "Amount", "minimum": 0 },
      "due": { "type": "string", "format": "date", "title": "Due date" },
      "tags": {
        "type": "array",
        "title": "Tags",
        "items": { "enum": ["travel", "food", "other"] }
      }
    }
  }
}
```

`schema` is a JSON Schema object with one property per field, shown in this
order. `required` lists the fields that must be filled in. A form has at most
100 fields.

### Without a version

You can also write the JSON Schema object directly, without `version` and
`schema` around it. Existing workflows use this notation, and it keeps working.
The difference is how mistakes are treated:

| Notation         | A field type or keyword that forms do not support                       |
| ---------------- | ----------------------------------------------------------------------- |
| With `version`   | The workflow is refused, and the error names the place and what to use  |
| Without          | The workflow loads, the editor shows a warning, the keyword is ignored  |

A field of an unsupported type cannot be filled in. It yields its `default`.

## Field types

| Field           | Schema                                                        | Value in the answer                                        |
| --------------- | ------------------------------------------------------------- | ---------------------------------------------------------- |
| Text            | `type: "string"`                                              | Text                                                       |
| Multi-line text | `type: "string"`, `multiline: true` (or `maxLength` over 200) | Text                                                       |
| E-mail          | `type: "string"`, `format: "email"`                           | Text                                                       |
| Web address     | `type: "string"`, `format: "uri"`                             | Text starting with `https://` or `http://`                 |
| Date            | `type: "string"`, `format: "date"`                            | `2026-12-20`                                               |
| Date and time   | `type: "string"`, `format: "date-time"`                       | `2026-12-20T14:30+01:00`, with the person's time zone      |
| Number          | `type: "number"`                                              | Number                                                     |
| Whole number    | `type: "integer"`                                             | Number                                                     |
| Yes or no       | `type: "boolean"`                                             | `true` or `false`                                          |
| Choice          | `enum`, or `anyOf` / `oneOf` of `const` and `title`           | The chosen value                                           |
| Multiple choice | `type: "array"` whose `items` are a choice                    | List of the chosen values                                  |
| Single file     | `type: "object"`, `format: "file"`                            | `{ path, name, mimeType, size }`                           |
| Multiple files  | `type: "array"` whose `items` are a file                      | List of such objects                                       |
| Table           | `type: "array"` whose `items` are an object with `properties` | List of rows, each an object with the columns              |

With `anyOf`, a choice shows a label that differs from the stored value:

```json5
"type": {
  "title": "Kind",
  "anyOf": [
    { "const": "debit", "title": "Expense" },
    { "const": "credit", "title": "Income" }
  ]
}
```

Every field takes `title` (the label), `description` (help text), and
`default` (not for files). These keywords limit the value:

| Field type      | Keywords                                                                          |
| --------------- | --------------------------------------------------------------------------------- |
| Text            | `minLength`, `maxLength`, `pattern` (regular expression, at most 200 characters)  |
| Number          | `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`        |
| Multiple choice | `minItems`, `maxItems`                                                            |
| Single file     | `accept`, `maxSizeMb` (default 20, at most 50)                                    |
| Multiple files  | `minItems`, `maxItems` (default 20, at most 50); `accept` and `maxSizeMb` in `items` |
| Table           | `minItems`, `maxItems` (rows, at most 500); each column takes the keywords of its type |

### Files

```json5
"receipts": {
  "type": "array",
  "title": "Receipts",
  "maxItems": 10,
  "items": { "type": "object", "format": "file", "accept": "image/*,application/pdf", "maxSizeMb": 10 }
}
```

`accept` lists the allowed types like the HTML attribute: MIME types
(`application/pdf`), groups (`image/*`), and extensions (`.csv`), separated by
commas. Palim looks at the content of a file, not only at what the browser
claims. When images are allowed, the portal also offers the camera.

Each file is uploaded as soon as it is picked, with its own progress, and can
be removed or tried again. It is stored outside the work directory until the
answer is sent, so an agent never sees a file nobody submitted. Then the files
of an answer are saved together under `uploads/portal/<id>/`, and the workflow
gets this for each:

```json
{ "path": "uploads/portal/6f1c…/receipt.jpg", "name": "receipt.jpg", "mimeType": "image/jpeg", "size": 183204 }
```

Files that were never sent are deleted after 24 hours. One account can have at
most 50 files or 300 MB waiting.

A field for multiple files always yields a list, even with `maxItems: 1`. Use a
single file when there is never more than one: its path is then simply
`{{trigger.payload.data.<field>.path}}`.

To process several files, run an iterator over the list, e.g. over
`{{trigger.payload.data.receipts}}`.

### Tables

A table lets a person check and correct many entries at once, for example all
bookings read from several receipts. Each row has the same columns:

```json5
"bookings": {
  "type": "array",
  "title": "Bookings",
  "items": {
    "type": "object",
    "required": ["date", "amount"],
    "properties": {
      "date": { "type": "string", "format": "date", "title": "Date" },
      "text": { "type": "string", "title": "Text" },
      "amount": { "type": "number", "title": "Amount", "minimum": 0 },
      "side": { "title": "Side", "anyOf": [{ "const": "debit", "title": "Debit" }, { "const": "credit", "title": "Credit" }] }
    }
  }
}
```

- A column is a field with a single value: text (all formats), number, yes/no,
  or a choice. Tables contain no multiple choices, files, or other tables.
- `items.required` lists the columns every row must fill in; `required` of the
  form decides whether the table needs any row at all. A table has at most 30
  columns and 500 rows.
- On wide screens the portal shows a table with one input per cell, on phones
  one card per row. People can add and remove rows. To prevent that, place the
  field with `{ "type": "field", "key": "bookings", "addRows": false, "removeRows": false }`
  in the [layout](#layout).
- A new row starts with each column's `default`.
- Each cell is checked like a field. A refused cell has the path of its row and
  column, e.g. `/bookings/2/amount` (see [Error codes](#error-codes)).

#### Hidden and read-only columns

Two keywords protect a column from changes. They are only for columns of a
table, not for fields of the form:

| Keyword            | Effect                                                       |
| ------------------ | ------------------------------------------------------------ |
| `"readOnly": true` | The column is shown as text and cannot be edited             |
| `"hidden": true`   | The column is not shown; its value is still part of each row |

Both get their values from the [prefilled](#prefilled-values) rows. A typical
use is a list of data table rows to choose from. The row's `_id` stays hidden
and tells the next step which row to update:

```json5
"form": {
  "version": 1,
  "schema": {
    "type": "object",
    "properties": {
      "stock": {
        "type": "array",
        "title": "Stock",
        "items": {
          "type": "object",
          "properties": {
            "_id": { "type": "integer", "hidden": true },
            "name": { "type": "string", "title": "Name", "readOnly": true },
            "taken": { "type": "boolean", "title": "Taken?" }
          }
        }
      }
    }
  },
  "initial": { "stock": "{{steps.query.result.rows}}" },
  "layout": [{ "type": "field", "key": "stock", "addRows": false, "removeRows": false }]
}
```

- The server checks these cells too. If a row does not have the hidden and
  read-only values of a prefilled row, the answer is refused with the code
  `locked`. Each prefilled row can be submitted once.
- In a row the person adds, these columns hold their `default` or stay empty.
  With `"addRows": false`, the server refuses added rows of such a table.
- `"removeRows": false` only removes the button; the server accepts an answer
  with fewer rows.
- These columns cannot be listed in `required` and cannot have
  [rules](#rules).
- **Hidden does not mean secret.** The browser receives the values, so do not
  put confidential data in a hidden column.

To write the corrected rows to a data table, pass the list on as it is, e.g.
`{{steps.review.result.data.bookings}}`.

## Prefilled values

`initial` fills in fields before the person sees the form, for example with
what an agent step read from a receipt. It replaces a field's `default`.

```json5
"form": {
  "version": 1,
  "schema": {
    "type": "object",
    "properties": {
      "vendor": { "type": "string", "title": "Vendor" },
      "amount": { "type": "number", "title": "Amount" },
      "rows": { "type": "array", "title": "Tags", "items": { "enum": ["travel", "food"] } }
    }
  },
  "initial": {
    "vendor": "{{steps.extract.result.vendor}}",
    "amount": "{{steps.extract.result.total}}"
  }
}
```

- In a [Human Task step](/reference/workflows/definitions/#human-tasks),
  values may be `{{template}}` expressions. They are resolved when the task is
  created, so the task keeps them even if the run changes later. `secret` and
  `env` are not allowed: prefilled values are shown in the browser.
- In a portal trigger there is no run yet, so values are fixed.
- A template yields text. It is converted to the field's type: `"12,50"` and
  `"12.50"` become a number, `"20.10.2025"` the date `2025-10-20`, `"true"` a
  yes/no, a JSON list a multiple choice or the rows of a table. Other date
  notations such as `10/20/2025` are ambiguous and stay out of the field; give
  the extracting agent step the type hint `"date"` so it answers `YYYY-MM-DD`.
- **A value that does not fit stays out of the field.** If the extraction
  delivers `"ca. 250"` for a number field, the field starts empty and shows
  *Recognized, but not usable here: ca. 250* below it, so the person can enter
  the right value. The task is still created, and the server log gets a
  warning. A fixed value that does not fit is an error when the workflow is
  saved.
- **A table is prefilled cell by cell.** Columns a row does not declare are
  dropped. A cell that does not fit its column stays empty and shows the hint
  below it; the other cells and rows are kept. To collect the rows of several
  results, combine `pluck` and `flatten`:
  `"{{flatten(pluck(steps.all.result.results, 'rows'))}}"`.
- File fields cannot be prefilled.

## Layout

`layout` decides how the form is shown: the order of the fields, headings,
columns, and blocks with content such as notes, files, and tables. It never
changes the answer; `schema` alone describes that. Without `layout`, the fields
are shown one below the other.

```json5
"form": {
  "version": 1,
  "schema": { "type": "object", "properties": { /* amount, date, costCenter, note */ } },
  "layout": [
    { "type": "notice", "tone": "warning", "text": "Compare the **amount** with the receipt." },
    {
      "type": "columns",
      "widths": [1, 2],
      "items": [
        [{ "type": "files", "title": "Receipt", "files": "{{trigger.payload.data.receipts}}" }],
        ["amount", "date", { "type": "group", "title": "Booking", "items": ["costCenter"] }]
      ]
    }
  ]
}
```

Each entry is a field key or one of these blocks:

| Block                                              | Shows                                                                                 |
| -------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `"amount"` or `{ type: "field", key: "amount" }`   | The field. For a table, `addRows: false` and `removeRows: false` keep the rows fixed |
| `{ type: "group", title, items }`                  | A heading with entries below it                                                       |
| `{ type: "columns", widths?, items }`              | 2 or 3 columns side by side (`items` is a list per column), stacked on phones. `widths` are relative, e.g. `[1, 2]` |
| `{ type: "markdown", text }`                       | Markdown text                                                                         |
| `{ type: "notice", tone?, text }`                  | A highlighted note; `tone` is `info` (default), `warning`, or `error`                 |
| `{ type: "files", title?, files }`                 | A preview of files from the work directory (task forms only, see below)               |
| `{ type: "table", title?, rows, columns? }`        | A table to read: `rows` is a list of objects, `columns` lists keys or `{ key, title }` (default: the keys of the first row) |

- Fields the layout leaves out are shown after it, so a required field is never
  hidden. A field placed twice, an unknown field, or an unknown block is an error
  when the workflow is saved.
- Groups and columns nest at most 4 deep; a layout has at most 200 entries, a
  table at most 500 rows and 30 columns, a `files` block at most 50 files.
- In a [Human Task step](/reference/workflows/definitions/#human-tasks), texts,
  `files`, and `rows` may be `{{template}}` expressions, resolved when the task
  is created. A template that yields a list (`rows`, `files`) yields its JSON.
  `secret` and `env` are not allowed.
- In a portal trigger there is no run yet: no templates, no `files` blocks, and
  `rows` is a fixed list.
- `group`, `markdown`, `notice`, `files`, and `table` blocks may have `visible`
  (see [Rules](#rules)). Hiding a group hides its fields.

### Files in the layout

`files` names files of the work directory: a path, a file object as a file
field delivers it (`{ path, name }`), or a list of them. The path is relative to
the work directory, or absolute as the agent sees it (`/home/user/work/...`).

When the task is created, Palim checks that each file exists inside the work
directory and records a hash of its content. If a file is missing, the step
fails with the path in the error. The portal shows:

- images inline, with a larger view on click
- CSV and TSV as a table, Markdown, JSON, and text
- every other file (PDF included) with its name, size, and a download button

The portal gets only the files listed in the task, and only while their content
is unchanged. If a workflow or the agent changes a file after the task was
created, the portal does not show it but says that it changed, so the file a
person approves is the one they were shown.

## Rules

Rules make a form react to what is entered: a field appears only when it is
needed, becomes required, or is computed from other fields. Checks test several
fields together.

```json5
"form": {
  "version": 1,
  "schema": { "type": "object", "properties": { /* bookings, total, costCenter, from, to, reason */ } },
  "rules": {
    "total": { "value": "round(sum(data.bookings, 'amount'), 2)" },
    "costCenter": { "visible": "data.total > 500", "required": "data.total > 500" },
    "reason": { "required": "outcome == 'reject'" },
    "bookings[].account": { "required": "row.side == 'debit'" },
    "bookings[].gross": { "value": "round(row.amount * 1.19, 2)" }
  },
  "checks": [
    { "assert": "!data.from || !data.to || data.from <= data.to", "message": "The end is before the start.", "fields": ["to"] }
  ]
}
```

| Rule       | Effect                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------ |
| `visible`  | The field is shown only while the rule holds. A hidden field's value is not sent and not checked; the workflow gets `null` (`[]` for lists) |
| `required` | The field is required while the rule holds, in addition to `schema.required`              |
| `value`    | The value is computed; the field shows it and cannot be edited. Whatever is sent for it is replaced |
| `checks`   | `assert` must hold, else `message` is shown at `fields` (or for the whole form)            |

- `rules` is keyed by field. A table column is written `<table>[].<column>`;
  columns have `required` and `value`, but no `visible`. To always hide a
  column, see [Hidden and read-only columns](#hidden-and-read-only-columns).
- File fields and tables cannot be computed. A computed value that does not fit
  its field (a text for a number, a fraction for an integer) leaves it empty.
- The portal evaluates the rules while the person types, and the server
  evaluates them again when the answer arrives, with the same code. What the
  server decides counts.

### Expressions

Rules are expressions, not templates: write `data.amount > 500`, without
`{{ }}`. Values from the run reach the form through [`initial`](#prefilled-values).

| Name      | Means                                          | Where                          |
| --------- | ---------------------------------------------- | ------------------------------ |
| `data`    | The form's values: `data.amount`, `data['cost center']` | Everywhere                     |
| `row`     | The current row of a table: `row.amount`       | Rules of columns               |
| `outcome` | The id of the answer given, e.g. `'reject'`    | `required` and `checks`        |

An expression may use literals (`500`, `'debit'`, `true`, `null`, `[1, 2]`),
field access with `.` and `[]`, comparisons (`== != < <= > >=`), `&&`, `||`,
`!`, `??`, `+ - * / %`, `? :`, and the
[template functions](/reference/workflows/template-functions/) by name, such as
`sum`, `round`, `length`, or `contains`. `==` compares strictly (`'1' == 1` is
false), but an empty field equals `null`. Reading a field that is not there
gives an empty value instead of an error.

Anything else is an error when the workflow is saved, among them `=` (use
`==`), arrow functions, method calls such as `data.rows.map(...)`, and names
other than the three above. An expression has at most 500 characters, a form at
most 100 rules and checks together.

Rules must not depend on each other in a circle: a computed field cannot read
itself, and a field's visibility cannot depend on a value computed from that
field. A cycle is an error when the workflow is saved.

When a rule cannot be evaluated, the form errs on the side of asking: the field
stays visible, keeps the requirement from the schema, a computed value stays
empty, and a check fails.

## Drafts

What a person types into a task is kept in their browser until they send the
answer, so a reload or a closed tab does not lose it. Drafts belong to the
account and the task, leave files out, and are removed when the answer is sent,
when the task is closed, when the person signs out, or after 14 days without a
change.

## The answer

The portal checks the input before sending it, and the server checks it again
with the same rules. The data a workflow gets always has exactly the declared
fields:

- An empty field is `null`, so `{{steps.review.result.data.note}}` resolves to an empty text.
- A multiple choice without a selection, a list without files, and a table without rows are `[]`, so an iterator can run over it.
- Every row of a table has exactly the declared columns; empty cells are `null`.
- Anything the form does not declare is dropped.

An answer may have at most 256 KB.

## Answers that do not need the form

Rejecting a task should not require a complete form. Two options of an outcome
control this:

```json5
"outcomes": [
  { "id": "approve", "label": "Approve", "style": "primary" },
  { "id": "reject", "label": "Reject", "style": "danger", "requiresForm": false, "requiresComment": true }
]
```

- `requiresForm: false`: required fields, limits, `required` rules, and checks do not apply to this answer. Values that were entered must still have the right type, and hidden and computed fields are handled as always. The default is `true`. Set it only on answers whose data the workflow does not use, such as "Reject": on "Approve" it lets incomplete data through.
- `requiresComment: true`: this answer needs a comment. `requireComment` on the step asks for one with every answer.

## Error codes

When an answer is refused, the API responds with `422`. `details` lists each
refused value with a JSON pointer, a code, and the details for a message:

```json
{
  "error": "Form data is invalid",
  "details": [
    { "path": "/amount", "code": "minimum", "params": { "limit": 0 } },
    { "path": "/due", "code": "format", "params": { "format": "date" } },
    { "path": "/bookings/2/amount", "code": "required" }
  ]
}
```

In a table the path names the row (counted from 0) and the column. The limits
`minItems` and `maxItems` of a table count rows.

The codes are `required`, `type`, `option` (not one of the choices), `format`,
`pattern`, `tooLarge`, `file` (an upload that is gone or belongs to someone else),
`locked` (a table row whose [hidden or read-only cells](#hidden-and-read-only-columns)
were changed, or that may not be added), `check` (a failed [check](#rules); `params.message` is its message), and the
name of the violated limit, e.g. `maxLength`.
