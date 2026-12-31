/**
 * Checks a form definition when it is saved. The format is a closed list:
 * whatever a form cannot do is reported instead of being ignored.
 *
 * Messages are English and name the right notation, because authors (people
 * and language models) correct a form by them.
 *
 * @module
 */

import { evaluateForm } from "./evaluate";
import { columnFields, enumOptions, formFields, isRecord } from "./fields";
import { DEFAULT_FILE_COUNT, isFileField, MAX_FILE_COUNT, MAX_FILE_SIZE_MB } from "./files";
import {
  LAYOUT_BLOCK_TYPES,
  MAX_LAYOUT_DEPTH,
  MAX_LAYOUT_FILES,
  MAX_LAYOUT_ITEMS,
  MAX_LAYOUT_TEXT_LENGTH,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWS,
  NOTICE_TONES,
  readFileEntries,
  TABLE_FIELD_OPTIONS,
} from "./layout";
import { isHiddenColumn, isLockedColumn } from "./locked";
import { isVersionedForm, normalizeForm } from "./normalize";
import { checkRules, VISIBLE_BLOCK_TYPES } from "./rules";
import { FORM_VERSION, type FormField, type FormProblem, type JsonSchema } from "./types";

/** Most fields of a form. */
export const MAX_FORM_FIELDS = 100;

/** Longest `pattern`. */
export const MAX_PATTERN_LENGTH = 200;

/** Parts of a versioned form. */
const FORM_KEYS = new Set(["version", "schema", "initial", "rules", "checks", "layout"]);

const ROOT_KEYS = new Set(["type", "title", "description", "properties", "required", "additionalProperties"]);
const COMMON_KEYS = ["type", "title", "description", "default"];
const TEXT_KEYS = ["format", "multiline", "minLength", "maxLength", "pattern"];
const NUMBER_KEYS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"];
const FILE_KEYS = ["accept", "maxSizeMb"];
const CHOICE_KEYS = ["enum", "anyOf", "oneOf"];

/** Keywords only a column of a table may use. */
const COLUMN_KEYS = ["readOnly", "hidden"];

/** Formats a text field may have. */
const TEXT_FORMATS = ["date", "date-time", "email", "uri"];

/** What a field may look like, for messages. */
const FIELD_TYPES =
  'use type "string" (optionally with multiline or format), "number", "integer", "boolean", a choice (enum, or anyOf of const + title), an array whose items are a choice, a file ({ type: "object", format: "file" }), an array whose items are a file, or a table (an array whose items are { type: "object", properties: { ... } })';

/** How a table field is written, for messages. */
const TABLE_NOTATION =
  '{ type: "array", items: { type: "object", required?: [...], properties: { <column>: { type: "string" }, ... } } }';

/** The keywords a field of a kind may use. */
function allowedKeys(field: FormField): string[] {
  switch (field.kind) {
    case "number":
    case "integer":
      return [...COMMON_KEYS, ...NUMBER_KEYS];
    case "boolean":
      return COMMON_KEYS;
    case "select":
      return [...COMMON_KEYS, ...CHOICE_KEYS];
    case "multiselect":
      return [...COMMON_KEYS, "items", "minItems", "maxItems", "uniqueItems"];
    case "file":
      return ["type", "title", "description", "format", ...FILE_KEYS];
    case "files":
    case "table":
      return ["type", "title", "description", "items", "minItems", "maxItems"];
    default:
      return [...COMMON_KEYS, ...TEXT_KEYS];
  }
}

/** Checks the choices of a field. */
function checkOptions(node: JsonSchema, path: string, report: (path: string, message: string) => void): void {
  const options = enumOptions(node) ?? [];
  const declared = (node.enum ?? node.anyOf ?? node.oneOf) as unknown[];
  if (options.length === 0 || options.length !== declared.length) {
    report(path, "a choice needs at least one option, and every option must be a text or a number");
  }
  if (new Set(options.map((o) => o.value)).size !== options.length) report(path, "the options must be unique");
}

/** Checks what a file field accepts. `node` describes one file. */
function checkFileNode(node: JsonSchema, path: string, report: (path: string, message: string) => void): void {
  if (node.accept !== undefined && typeof node.accept !== "string") {
    report(path, '"accept" must be a text such as "image/*,application/pdf,.csv"');
  }
  const size = node.maxSizeMb;
  if (size !== undefined && (typeof size !== "number" || size <= 0 || size > MAX_FILE_SIZE_MB)) {
    report(path, `"maxSizeMb" must be a number above 0 and at most ${MAX_FILE_SIZE_MB}`);
  }
}

/** Checks a field that takes several files. */
function checkFileList(schema: JsonSchema, path: string, report: (path: string, message: string) => void): void {
  const items = schema.items as JsonSchema;
  const allowed = ["type", "format", ...FILE_KEYS];
  for (const key of Object.keys(items)) {
    if (!allowed.includes(key)) {
      report(`${path}.items`, `"${key}" is not supported here; allowed: ${allowed.join(", ")}`);
    }
  }
  checkFileNode(items, `${path}.items`, report);
  const { minItems, maxItems } = schema;
  if (typeof maxItems === "number" && (maxItems < 1 || maxItems > MAX_FILE_COUNT)) {
    report(path, `"maxItems" of a file field must be between 1 and ${MAX_FILE_COUNT}`);
  }
  if (typeof minItems === "number" && minItems > (typeof maxItems === "number" ? maxItems : DEFAULT_FILE_COUNT)) {
    report(path, `"minItems" is larger than the most files allowed ("maxItems", default ${DEFAULT_FILE_COUNT})`);
  }
}

/** Checks a table field: its rows' shape, its row limits, and every column like a field. */
function checkTableField(field: FormField, path: string, report: (path: string, message: string) => void): void {
  const items = field.schema.items as JsonSchema;
  for (const key of Object.keys(items)) {
    if (!["type", "properties", "required"].includes(key)) {
      report(`${path}.items`, `"${key}" is not supported here; allowed: type, properties, required`);
    }
  }
  const properties = isRecord(items.properties) ? items.properties : null;
  const count = properties ? Object.keys(properties).length : 0;
  if (!properties || count === 0 || count > MAX_TABLE_COLUMNS) {
    report(`${path}.items.properties`, `a table has 1 to ${MAX_TABLE_COLUMNS} columns; write it as ${TABLE_NOTATION}`);
  }
  if (items.required !== undefined) {
    if (!Array.isArray(items.required)) report(`${path}.items.required`, "must be a list of column names");
    else {
      for (const key of items.required) {
        if (typeof key !== "string" || !properties || !Object.hasOwn(properties, key)) {
          report(`${path}.items.required`, `${JSON.stringify(key)} is not a column of the table`);
        }
      }
    }
  }
  const columns = columnFields(field);
  for (const key of Object.keys(properties ?? {})) {
    if (!columns.some((c) => c.key === key)) report(`${path}.items.properties.${key}`, "is not a valid column");
  }
  for (const column of columns) {
    const at = `${path}.items.properties.${column.key}`;
    if (column.kind === "table" || column.kind === "multiselect" || isFileField(column)) {
      report(at, "a column holds a single value: no multiple choice, no files, no tables");
    } else {
      checkField(column, report, at, COLUMN_KEYS);
    }
    for (const key of COLUMN_KEYS) {
      const value = column.schema[key];
      if (value !== undefined && typeof value !== "boolean") report(at, `"${key}" must be true or false`);
    }
    if (column.required && isLockedColumn(column)) {
      report(at, "a hidden or read-only column cannot be required: the person could not fill it in");
    }
  }
  if (columns.length > 0 && columns.every(isHiddenColumn)) {
    report(`${path}.items.properties`, "at least one column must be shown, not hidden");
  }
  const { minItems, maxItems } = field.schema;
  if (typeof maxItems === "number" && (maxItems < 1 || maxItems > MAX_TABLE_ROWS)) {
    report(path, `"maxItems" of a table must be between 1 and ${MAX_TABLE_ROWS}`);
  }
  if (typeof minItems === "number" && minItems > (typeof maxItems === "number" ? maxItems : MAX_TABLE_ROWS)) {
    report(path, `"minItems" is larger than the most rows allowed ("maxItems", at most ${MAX_TABLE_ROWS})`);
  }
}

/**
 * Checks one field; `path` is where it is (default: the form's property),
 * `extraKeys` are keywords it may use besides those of its kind.
 */
function checkField(
  field: FormField,
  report: (path: string, message: string) => void,
  path = `schema.properties.${field.key}`,
  extraKeys: string[] = [],
): void {
  const { schema } = field;
  if (field.kind === "unsupported") {
    const type = schema.type === undefined ? "no type" : `type ${JSON.stringify(schema.type)}`;
    report(path, `this field type is not supported (${type}); ${FIELD_TYPES}`);
    return;
  }

  const allowed = [...allowedKeys(field), ...extraKeys];
  for (const key of Object.keys(schema)) {
    if (!allowed.includes(key)) report(path, `"${key}" is not supported here; allowed: ${allowed.join(", ")}`);
  }
  if (field.kind === "select") checkOptions(schema, path, report);
  if (field.kind === "multiselect") checkOptions(schema.items as JsonSchema, `${path}.items`, report);
  if (field.kind === "file") checkFileNode(schema, path, report);
  if (field.kind === "files") checkFileList(schema, path, report);
  if (field.kind === "table") checkTableField(field, path, report);
  if (field.kind !== "file" && schema.format !== undefined && !TEXT_FORMATS.includes(schema.format as string)) {
    report(path, `unknown format ${JSON.stringify(schema.format)}; allowed: ${TEXT_FORMATS.join(", ")}`);
  }
  for (const key of [...NUMBER_KEYS, "minLength", "maxLength", "minItems", "maxItems"]) {
    if (schema[key] !== undefined && typeof schema[key] !== "number") report(path, `"${key}" must be a number`);
  }
  if (typeof schema.multipleOf === "number" && schema.multipleOf <= 0) {
    report(path, '"multipleOf" must be greater than 0');
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== "string" || schema.pattern.length > MAX_PATTERN_LENGTH) {
      report(path, `"pattern" must be a text of at most ${MAX_PATTERN_LENGTH} characters`);
    } else {
      try {
        new RegExp(schema.pattern);
      } catch {
        report(path, '"pattern" is not a valid regular expression');
      }
    }
  }
  // File fields and tables have no default; the keyword check above reports it.
  if (schema.default !== undefined && !isFileField(field) && field.kind !== "table") {
    const form = { version: FORM_VERSION, schema: { properties: { [field.key]: schema } } } as const;
    if (!evaluateForm(form, { [field.key]: schema.default }).valid) {
      report(path, `the default ${JSON.stringify(schema.default)} is not a valid value of this field`);
    }
  }
}

/**
 * Checks a form definition.
 *
 * @param form - The form as authored (versioned, or a plain JSON Schema)
 * @returns The problems found (empty when the form is fine)
 */
export function checkForm(form: unknown): FormProblem[] {
  const problems: FormProblem[] = [];
  const report = (path: string, message: string) => void problems.push({ path, message });
  if (!isRecord(form)) return [{ path: "", message: "a form must be an object" }];

  if (isVersionedForm(form)) {
    if (form.version !== FORM_VERSION) {
      report("version", `unknown version ${JSON.stringify(form.version)}; use ${FORM_VERSION}`);
    }
    for (const key of Object.keys(form)) {
      if (FORM_KEYS.has(key)) continue;
      report(key, `unknown key; a form has ${[...FORM_KEYS].join(", ")}`);
    }
    if (!isRecord(form.schema)) {
      report("schema", 'missing; use { "type": "object", "properties": { ... } }');
      return problems;
    }
  }

  const spec = normalizeForm(form)!;
  const { schema } = spec;
  if (schema.type !== undefined && schema.type !== "object") report("schema.type", 'must be "object"');
  for (const key of Object.keys(schema)) {
    if (!ROOT_KEYS.has(key)) report("schema", `"${key}" is not supported here; allowed: ${[...ROOT_KEYS].join(", ")}`);
  }
  if (schema.properties !== undefined && !isRecord(schema.properties)) {
    report("schema.properties", "must be an object with one entry per field");
    return problems;
  }

  const properties = (schema.properties ?? {}) as Record<string, unknown>;
  const keys = Object.keys(properties);
  if (keys.length > MAX_FORM_FIELDS) {
    report("schema.properties", `a form has at most ${MAX_FORM_FIELDS} fields, this one has ${keys.length}`);
  }
  if (schema.required !== undefined) {
    if (!Array.isArray(schema.required)) {
      report("schema.required", "must be a list of field names");
    } else {
      for (const key of schema.required) {
        if (typeof key !== "string" || !Object.hasOwn(properties, key)) {
          report("schema.required", `${JSON.stringify(key)} is not a field of the form`);
        }
      }
    }
  }
  const fields = formFields(spec);
  for (const key of keys) {
    if (!fields.some((f) => f.key === key)) report(`schema.properties.${key}`, "is not a valid field");
  }
  for (const field of fields) checkField(field, report);
  if (form.initial !== undefined) checkInitial(form.initial, fields, report);
  if (form.layout !== undefined) checkLayout(form.layout, fields, report);
  problems.push(...checkRules(spec));
  if (isRecord(form.initial) && isRecord(form.rules)) {
    for (const key of Object.keys(form.initial)) {
      const rules = form.rules[key];
      if (isRecord(rules) && rules.value !== undefined) {
        report(`initial.${key}`, `the field is computed (rules.${key}.value), so it cannot be prefilled`);
      }
    }
  }
  return problems;
}

/**
 * Checks the shape of `initial`. Whether a value fits its field is not an
 * error here: a value that does not fit is shown as a hint (see `prefill`).
 */
function checkInitial(initial: unknown, fields: FormField[], report: (path: string, message: string) => void): void {
  if (!isRecord(initial)) {
    report("initial", "must be an object with one value per field key");
    return;
  }
  for (const [key, value] of Object.entries(initial)) {
    const field = fields.find((f) => f.key === key);
    if (!field) report(`initial.${key}`, "is not a field of the form");
    else if (isFileField(field)) report(`initial.${key}`, "file fields cannot be prefilled");
    else if (isRecord(value)) report(`initial.${key}`, "must be a text, a number, a yes/no, or a list");
  }
}

/** The keys each block type may have. */
const BLOCK_KEYS: Record<(typeof LAYOUT_BLOCK_TYPES)[number], string[]> = {
  field: ["type", "key", ...TABLE_FIELD_OPTIONS],
  group: ["type", "title", "items"],
  columns: ["type", "widths", "items"],
  markdown: ["type", "text"],
  notice: ["type", "tone", "text"],
  files: ["type", "title", "files"],
  table: ["type", "title", "rows", "columns"],
};

/** How each block is written, for messages. */
const BLOCK_NOTATION =
  'a field key, or a block: { type: "field", key, addRows?, removeRows? }, { type: "group", title, items: [...] }, ' +
  '{ type: "columns", widths?: [1, 2], items: [[...], [...]] }, { type: "markdown", text }, ' +
  '{ type: "notice", tone?: "info" | "warning" | "error", text }, { type: "files", title?, files }, ' +
  '{ type: "table", title?, rows, columns?: [...] }';

/** Checks a text of a block. */
function checkText(value: unknown, path: string, report: (path: string, message: string) => void, required: boolean) {
  if (value === undefined && !required) return;
  if (typeof value !== "string" || (required && value.trim() === "")) report(path, "must be a non-empty text");
  else if (value.length > MAX_LAYOUT_TEXT_LENGTH) report(path, `must be at most ${MAX_LAYOUT_TEXT_LENGTH} characters`);
}

/** Checks the `files` of a `files` block: text (a path or a template), or a list of paths and file objects. */
function checkFilesValue(value: unknown, path: string, report: (path: string, message: string) => void): void {
  if (typeof value === "string") {
    if (value.trim() === "")
      report(path, 'must name the files: a path, a list, or a template such as "{{trigger.payload.data.receipts}}"');
    return;
  }
  const entries = Array.isArray(value) ? readFileEntries(value) : null;
  if (!entries) {
    report(path, "must be a path, a file object ({ path, name? }), a list of them, or a template that yields one");
  } else if (entries.length > MAX_LAYOUT_FILES) {
    report(path, `a files block shows at most ${MAX_LAYOUT_FILES} files`);
  }
}

/** Checks the `rows` and `columns` of a `table` block. */
function checkTable(block: Record<string, unknown>, path: string, report: (path: string, message: string) => void) {
  const { rows, columns } = block;
  if (typeof rows === "string") {
    if (rows.trim() === "") report(`${path}.rows`, "must be a list of objects, or a template that yields one");
  } else if (!Array.isArray(rows) || !rows.every(isRecord)) {
    report(`${path}.rows`, "must be a list of objects, or a template that yields one");
  } else if (rows.length > MAX_TABLE_ROWS) {
    report(`${path}.rows`, `a table has at most ${MAX_TABLE_ROWS} rows`);
  }
  if (columns === undefined) return;
  const valid =
    Array.isArray(columns) &&
    columns.every(
      (c) =>
        (typeof c === "string" && c !== "") ||
        (isRecord(c) &&
          typeof c.key === "string" &&
          c.key !== "" &&
          (c.title === undefined || typeof c.title === "string") &&
          Object.keys(c).every((k) => k === "key" || k === "title")),
    );
  if (!valid) report(`${path}.columns`, "must be a list of keys, or of { key, title? }");
  else if (columns.length === 0 || columns.length > MAX_TABLE_COLUMNS) {
    report(`${path}.columns`, `a table has 1 to ${MAX_TABLE_COLUMNS} columns`);
  }
}

/**
 * Checks `layout`: every entry is a field key or a known block, every field is
 * placed at most once, nesting and size stay within the limits.
 */
function checkLayout(layout: unknown, fields: FormField[], report: (path: string, message: string) => void): void {
  if (!Array.isArray(layout)) {
    report("layout", `must be a list; each entry is ${BLOCK_NOTATION}`);
    return;
  }
  const keys = new Set(fields.map((f) => f.key));
  const placed = new Set<string>();
  let count = 0;

  const placeField = (key: unknown, path: string) => {
    if (typeof key !== "string" || !keys.has(key)) report(path, `${JSON.stringify(key)} is not a field of the form`);
    else if (placed.has(key)) report(path, `the field "${key}" is placed twice`);
    else placed.add(key);
  };

  const checkItems = (items: unknown, path: string, depth: number) => {
    if (!Array.isArray(items)) {
      report(path, "must be a list");
      return;
    }
    for (const [i, item] of items.entries()) checkItem(item, `${path}[${i}]`, depth);
  };

  const checkItem = (item: unknown, path: string, depth: number) => {
    count++;
    if (typeof item === "string") {
      placeField(item, path);
      return;
    }
    if (!isRecord(item) || !(LAYOUT_BLOCK_TYPES as readonly unknown[]).includes(item.type)) {
      const type = isRecord(item) && item.type !== undefined ? ` (type ${JSON.stringify(item.type)})` : "";
      report(path, `unknown entry${type}; use ${BLOCK_NOTATION}`);
      return;
    }
    const type = item.type as (typeof LAYOUT_BLOCK_TYPES)[number];
    for (const key of Object.keys(item)) {
      // `visible` is checked with the rules (see `checkRules`).
      if (key === "visible" && (VISIBLE_BLOCK_TYPES as readonly string[]).includes(type)) continue;
      if (!BLOCK_KEYS[type].includes(key)) {
        report(path, `"${key}" is not supported in a ${type} block; allowed: ${BLOCK_KEYS[type].join(", ")}`);
      }
    }
    switch (type) {
      case "field": {
        placeField(item.key, `${path}.key`);
        const field = fields.find((f) => f.key === item.key);
        for (const option of TABLE_FIELD_OPTIONS) {
          if (item[option] === undefined) continue;
          if (typeof item[option] !== "boolean") report(`${path}.${option}`, "must be true or false");
          else if (field && field.kind !== "table") report(`${path}.${option}`, "only a table field has rows");
        }
        break;
      }
      case "group":
        checkText(item.title, `${path}.title`, report, true);
        if (depth >= MAX_LAYOUT_DEPTH) report(path, `groups and columns nest at most ${MAX_LAYOUT_DEPTH} deep`);
        else checkItems(item.items, `${path}.items`, depth + 1);
        break;
      case "columns": {
        const columns = item.items;
        if (!Array.isArray(columns) || columns.length < 2 || columns.length > 3) {
          report(`${path}.items`, "must be a list of 2 or 3 columns, each a list of entries: [[...], [...]]");
          break;
        }
        const { widths } = item;
        if (
          widths !== undefined &&
          (!Array.isArray(widths) ||
            widths.length !== columns.length ||
            !widths.every((w) => typeof w === "number" && w > 0 && w <= 12))
        ) {
          report(`${path}.widths`, "must be one number per column, each above 0 and at most 12, e.g. [1, 2]");
        }
        if (depth >= MAX_LAYOUT_DEPTH) report(path, `groups and columns nest at most ${MAX_LAYOUT_DEPTH} deep`);
        else for (const [c, column] of columns.entries()) checkItems(column, `${path}.items[${c}]`, depth + 1);
        break;
      }
      case "markdown":
        checkText(item.text, `${path}.text`, report, true);
        break;
      case "notice":
        checkText(item.text, `${path}.text`, report, true);
        if (item.tone !== undefined && !(NOTICE_TONES as readonly unknown[]).includes(item.tone)) {
          report(`${path}.tone`, `must be one of ${NOTICE_TONES.join(", ")}`);
        }
        break;
      case "files":
        checkText(item.title, `${path}.title`, report, false);
        if (item.files === undefined) report(`${path}.files`, "missing; name the files to show");
        else checkFilesValue(item.files, `${path}.files`, report);
        break;
      case "table":
        checkText(item.title, `${path}.title`, report, false);
        checkTable(item, path, report);
        break;
    }
  };

  checkItems(layout, "layout", 0);
  if (count > MAX_LAYOUT_ITEMS)
    report("layout", `a layout has at most ${MAX_LAYOUT_ITEMS} entries, this one has ${count}`);
}
