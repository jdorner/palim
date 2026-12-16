---
title: Data Tables
description: Keep structured data in typed tables, import and export it, and use it from workflows and the chat.
---

Data tables hold structured data that outlives a single run: a customer
list to look up, a set of already handled IDs, collected orders, results
for a report. You define the columns and their types; workflows and the
agent read and write rows, and you can view and edit them in the UI.

Data Tables is an extension and starts switched off. Turn it on under
**Settings → Extensions** (see [Extensions](/guide/extensions/)); the
**Data Tables** page then appears in the sidebar.

Everyone can view tables. Creating, changing, and deleting tables and rows
needs the permission `datatables:write`, which the built-in `user` role has.

## The table view

**Data Tables** lists every table as a card with its row count and columns.
Click a card to open the table:

![A data table of support tickets: six rows with ticket number, subject, category, priority, date, and an answered flag](../../../assets/screenshots/datatables-view.png)

- The title row shows the table's name for workflows (here `tickets`), the
  row count, and the key column, if the table has one.
- Click a column header to sort by it: ascending, descending, off.
- **Filter** adds conditions, such as _Category_ `=` _billing_ or
  _Subject_ _contains_ _invoice_. A row is shown when it matches all of them.
- Double-click a cell to edit it. **Enter** saves, **Escape** cancels.
- **Add row** adds a row. Select rows with the checkboxes to delete them,
  or use **Delete all rows** to empty the table and keep its columns.
- The view shows 50 rows per page and refreshes by itself when a workflow
  or the agent changes the table.
- **Export** downloads what you see, with filters and sorting, as CSV or
  Excel. The column labels become the headers.

## Create a table

**Add Table** opens the table form:

- **Label**: the display name, e.g. _Support tickets_.
- **Name**: the name workflows and the agent use, e.g. `tickets`:
  lowercase letters, digits, `-` and `_`.
- **Description** (optional).
- **Columns**, one line each:

| Field      | Meaning                                                                                |
| ---------- | -------------------------------------------------------------------------------------- |
| Label      | Display name and export header                                                         |
| Key        | The column's name in workflows and filters: lowercase letters, digits, and `_`         |
| Type       | Text, Number, Integer, Boolean, Date, Date & time, or JSON                             |
| Req.       | Rows must have a value here                                                            |
| Uniq.      | No two rows may have the same value here                                               |
| Key column | At most one per table. Identifies a row when a workflow updates or inserts rows by key |
| Default    | Value for new rows that leave the column out                                           |

Values are converted to the column's type whenever a row is written, so a
number that arrives as text is stored as a number. The conversion is
forgiving:

- **Numbers**: `1.5` and `1,5`, also with thousands separators
  (`1.234,56` or `1,234.56`).
- **Booleans**: `true`/`false`, `yes`/`no`, `ja`/`nein`, `1`/`0`, and `x`.
- **Dates**: `2026-12-16` and `16.12.2026`.

A value that cannot be converted, or a missing required value, rejects the
row.

### Change the columns

**Edit table** in the table view opens the same form. Existing rows are
adapted when you save:

- Changing a key keeps the column's values.
- Removing a column deletes its values from every row; you are asked to
  confirm.
- Changing a type converts the values. When some cannot be converted, or a
  required column would be empty, the form lists the affected rows.
  **Save anyway and clear failing values** empties those values.
- A column can only become unique while it holds no duplicates.

Workflows that use a renamed or removed column need to be adapted too; the
[workflow editor](/guide/workflow-editor/) warns about columns that no
longer exist.

## Import a CSV or Excel file

**Import File** in the list, or **Import** in a table view, starts the
import:

1. **File**: pick a `.csv` or `.xlsx` file, up to 20 MB and 100,000 rows.
   The separator of a CSV file is detected; for a workbook, pick the sheet.
   Untick **First row contains headers** if the file has none. Old `.xls`
   files need to be saved as `.xlsx` first.
2. **Target**:
   - **New table (columns from this file)**: Palim suggests a column per
     file column, with the narrowest type that fits the values. Values with
     leading zeros, such as postal codes, stay text. Check labels, keys, and
     types before you create the table.
   - **An existing table**: **Append rows** or **Replace all rows**, and
     pick the file column for each table column. Columns with the same name
     or label are matched already.
3. The result lists rows that were skipped because a value did not fit,
   with their row number in the file.

## Use a table in a workflow

Six step types work with data tables. In the
[workflow editor](/guide/workflow-editor/) their **Table** field is a
dropdown of the existing tables:

| Step type          | Does                                                           |
| ------------------ | -------------------------------------------------------------- |
| **Insert Rows**    | Adds one row, or a list of rows from an earlier step           |
| **Upsert Rows**    | Updates the rows whose key column matches, and adds the others |
| **Update Rows**    | Changes columns of the rows that match the conditions          |
| **Delete Rows**    | Deletes the rows that match the conditions                     |
| **Truncate Table** | Deletes all rows                                               |
| **Query Table**    | Reads the rows that match the conditions, sorted and limited   |

Conditions are a list of _column_, _operator_, _value_, and a row must
match all of them. After a **Query Table** step, later steps can use the
first row's columns: autocomplete in the editor offers them.

The easiest way to set this up is the chat: describe what the workflow
should store or look up, e.g. "Save every new ticket in the table tickets,
and skip ticket numbers that are already in it."

## Tables in the chat

The agent can list tables, create them, and read and write rows. Ask in
your own words:

- "Create a table for our customers with name, email, and city."
- "Which tickets in the table tickets are not answered yet?"
- "Add the five products from products.csv in my work folder to the table
  products."

After it changed a table, the agent shows it as a card in the chat: the
row and column count and the first rows, with a link to the table view. The
agent acts with your permissions. It cannot change columns or delete tables;
do that on the page.

## Reference

- [Data Tables extension](/extensions/datatables/): the step types' fields
  and outputs, the agent's `datatable` command, and the HTTP API
- [Step types](/reference/step-types/): one page per step type
