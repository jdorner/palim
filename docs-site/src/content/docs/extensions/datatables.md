---
title: Data Tables
description: Optional typed JSON-row tables for operators, workflows, and agents.
---

The Data Tables extension stores structured data in typed tables that you define. Workflows and the agent can use them, for lookup lists, dedupe sets, collected records or results that must outlive a run. Tables live in Palim's database.

You can:

- define a table in the UI, or derive its columns from a CSV/Excel file;
- import CSV/XLSX data, then inspect, filter, edit and export it in the UI;
- change rows from workflows with six step types (insert, update, delete, truncate, upsert, query);
- create tables and read and write rows from the agent with the `datatable` command.

Data Tables is optional: enable it under **Settings > Extensions**, and the page appears in the sidebar.

## In the UI

The Data Tables page, creating and changing tables, the column types and how
values are converted, and the CSV/Excel import are described in the user
guide: [Data Tables](/guide/data-tables/). This page covers the step types,
the agent command, and the HTTP API.

In column definitions of the API and the agent command, a column is
`{ key, label, type, required?, unique?, default? }`, and `type` is one of
`text`, `number`, `integer`, `boolean`, `date` (`YYYY-MM-DD`), `datetime`
(ISO 8601, UTC), or `json`.

## Workflow step types

All step types take a `table` field. The editor offers a dropdown of the existing tables, and the field also accepts `{{template}}` expressions. String values support templates and are converted to the column type.

`where` is a list of conditions that must all match: `{ column, op, value }`.

- Operators: `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `contains`, `startsWith`, `in` (comma-separated values), `isNull`, `notNull`.
- Besides the table's columns, conditions can use the row metadata `_id`, `_createdAt` and `_updatedAt`.

### datatable-insert

Inserts one row from `values`, several rows from `rows`, or both. The whole batch is written or nothing is.

```json5
"save-order": {
  "type": "datatable-insert",
  "table": "orders",
  "values": { "order_no": "{{trigger.payload.id}}", "amount": "{{trigger.payload.total}}" }
}
```

`rows` is a template that resolves to a JSON object or array of objects, for example `"{{steps.fetch.result.items}}"`. Output: `{ inserted, ids }`.

### datatable-upsert

Inserts rows, or updates the rows whose key column matches. `keyColumn` defaults to the table's key column. Updated rows keep the values of columns the input leaves out. It takes the same `values` and `rows` inputs as insert. Output: `{ inserted, updated, ids }`.

### datatable-update

Sets the columns in `set` on every row that matches `where`. Output: `{ updated }`.

```json5
"mark-paid": {
  "type": "datatable-update",
  "table": "orders",
  "where": [{ "column": "order_no", "op": "eq", "value": "{{trigger.payload.id}}" }],
  "set": { "paid": "true" }
}
```

### datatable-delete

Deletes the rows that match `where`. Without conditions, the step fails unless `all: true` is set. Output: `{ deleted }`.

### datatable-truncate

Deletes every row of the table. Output: `{ deleted }`.

### datatable-query

Returns the rows that match `where`, sorted by `orderBy` (with `desc`), up to `limit` rows (default 100, at most 1000).

Output: `{ rows, count, total, first }`.

- `first` is the first row, or `null` when nothing matches.
- When `table` is a fixed name, the editor knows the table's columns, so `{{steps.<slug>.result.first.<column>}}` autocompletes, as does `{{item.<column>}}` inside an iterator over `{{steps.<slug>.result.rows}}`. This works before the workflow is saved, and references to unknown columns are reported as template warnings.

```json5
"lookup-customer": {
  "type": "datatable-query",
  "table": "customers",
  "where": [{ "column": "email", "op": "eq", "value": "{{trigger.payload.from}}" }],
  "limit": 1
}
```

When `table` and the column names are fixed (not templates), `workflow validate`/`write` and the editor warn about a table or column that doesn't exist. It is a warning, not an error, because the table may be created before the workflow runs. When a step follows an agent step, the engine checks the same before the transition. If they don't exist, the agent is asked to repair its output.

## Agent command

The `datatables` skill gives the agent a `datatable` command. It calls the extension's API with the identity of the current job: in the chat the user's permissions apply, in a workflow step those of the built-in `system:workflows` account, which may write Data Tables.

```bash
datatable list
datatable schema <table>
datatable create '<json>'                # or --file def.json, or stdin
datatable query <table> [--where col:op:value]... [--sort col] [--desc] [--limit n] [--offset n] [--json]
datatable insert <table> '<json>'        # or --file data/rows.json, or stdin
datatable upsert <table> '<json>' [--key col]
datatable update <table> --where ... --set col=value [--set ...] [--all]
datatable delete <table> --where ... | --id <id> [--id ...]
datatable truncate <table>
```

A `--where` condition is `column:op:value`, or `column=value` for `eq`.
`query` returns 50 rows unless `--limit` says otherwise (at most 1000).

`create` takes the same definition as `POST /tables`: `{ name, label?, description?, columns, keyColumn? }`. A column's `label` may be left out; it defaults to the key. The agent can't change columns or delete tables.

To show a table in the chat, the agent runs `present datatables:table <table>`. The card shows the table's label, row and column count, and its first five rows (at most six columns), and updates when the table changes. Its "Open" link leads to the table on the Data Tables page. A deleted table leaves the card as "No longer available".

To show only part of a table, the agent passes a view: `present datatables:table artikel --data '{"filters":[{"column":"aktiv","op":"eq","value":true}],"sort":{"column":"preis","desc":true},"title":"Aktive Artikel"}'`. `filters` takes the same conditions as `datatable query --where`, `sort` a column and an optional `desc`, and `title` a heading for the card; all three are optional. The card shows the filters and the order, counts the matching rows ("3 of 4 rows match") and previews the first of them. The view is evaluated live, so the card stays current as rows change, and the "Open" link opens the table with the same filters and order. A filter on a column that does not exist is refused when the agent presents the card.

## HTTP API

Routes are mounted under `/ext/datatables/`.

- `GET` routes are open to every signed-in user.
- All other routes need `datatables:write`. The built-in `user` role has it.
- Errors return `{ error, details? }`. `details.rows` lists row-level errors.

| Method | Path                        | Description                                                                                                                                                                       |
| ------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/tables`                   | List tables with columns and row counts                                                                                                                                           |
| POST   | `/tables`                   | Create a table: `{ name, label?, description?, columns, keyColumn? }`                                                                                                             |
| GET    | `/tables/:name`             | Table definition and row count                                                                                                                                                    |
| PUT    | `/tables/:name`             | Update: `{ label?, description?, columns?, renames?: { oldKey: newKey }, keyColumn?, force? }`                                                                                    |
| DELETE | `/tables/:name`             | Delete the table and its rows                                                                                                                                                     |
| GET    | `/tables/:name/rows`        | Query: `filter` (JSON array of conditions), `sort`, `desc`, `limit` (≤ 1000), `offset`                                                                                            |
| POST   | `/tables/:name/rows`        | Insert: `{ rows: [...] }`                                                                                                                                                         |
| PUT    | `/tables/:name/rows/:id`    | Patch one row: `{ values }`                                                                                                                                                       |
| POST   | `/tables/:name/rows/update` | Update by filter: `{ filters?, values }`                                                                                                                                          |
| POST   | `/tables/:name/rows/upsert` | Upsert: `{ rows, keyColumn? }`                                                                                                                                                    |
| POST   | `/tables/:name/rows/delete` | Delete: `{ ids?, filters? }` (at least one)                                                                                                                                       |
| POST   | `/tables/:name/truncate`    | Delete all rows                                                                                                                                                                   |
| GET    | `/tables/:name/export`      | Download: `format=csv\|xlsx`, plus optional `filter`, `sort`, `desc`                                                                                                              |
| POST   | `/import/preview`           | Multipart `file`, `headerRow?`, `sheet?`, `delimiter?`. Returns headers, inferred columns and sample rows                                                                         |
| POST   | `/import`                   | Multipart `file` + `options` (JSON): `{ mode: "create"\|"append"\|"replace", table, mapping?: { columnKey: fileColumnIndex }, headerRow?, sheet?, columns?, label?, keyColumn? }` |

After each change, the extension sends a `table_changed` UI event (`{ table, deleted? }`) to open pages.
