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
import { enumOptions, formFields, isRecord } from "./fields";
import { DEFAULT_FILE_COUNT, isFileField, MAX_FILE_COUNT, MAX_FILE_SIZE_MB } from "./files";
import { isVersionedForm, normalizeForm } from "./normalize";
import { FORM_VERSION, type FormField, type FormProblem, type JsonSchema } from "./types";

/** Most fields of a form. */
export const MAX_FORM_FIELDS = 100;

/** Longest `pattern`. */
export const MAX_PATTERN_LENGTH = 200;

/** Parts of a versioned form. */
const FORM_KEYS = new Set(["version", "schema", "initial"]);

/** Parts of the format that are specified but not available yet. */
const PLANNED_KEYS = new Set(["rules", "checks", "layout"]);

const ROOT_KEYS = new Set(["type", "title", "description", "properties", "required", "additionalProperties"]);
const COMMON_KEYS = ["type", "title", "description", "default"];
const TEXT_KEYS = ["format", "multiline", "minLength", "maxLength", "pattern"];
const NUMBER_KEYS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"];
const FILE_KEYS = ["accept", "maxSizeMb"];
const CHOICE_KEYS = ["enum", "anyOf", "oneOf"];

/** Formats a text field may have. */
const TEXT_FORMATS = ["date", "date-time", "email", "uri"];

/** What a field may look like, for messages. */
const FIELD_TYPES =
  'use type "string" (optionally with multiline or format), "number", "integer", "boolean", a choice (enum, or anyOf of const + title), an array whose items are a choice, a file ({ type: "object", format: "file" }), or an array whose items are a file';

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

/** Checks one field. */
function checkField(field: FormField, report: (path: string, message: string) => void): void {
  const path = `schema.properties.${field.key}`;
  const { schema } = field;
  if (field.kind === "unsupported") {
    const type = schema.type === undefined ? "no type" : `type ${JSON.stringify(schema.type)}`;
    report(path, `this field type is not supported (${type}); ${FIELD_TYPES}`);
    return;
  }

  const allowed = allowedKeys(field);
  for (const key of Object.keys(schema)) {
    if (!allowed.includes(key)) report(path, `"${key}" is not supported here; allowed: ${allowed.join(", ")}`);
  }
  if (field.kind === "select") checkOptions(schema, path, report);
  if (field.kind === "multiselect") checkOptions(schema.items as JsonSchema, `${path}.items`, report);
  if (field.kind === "file") checkFileNode(schema, path, report);
  if (field.kind === "files") checkFileList(schema, path, report);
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
  // File fields have no default; the keyword check above reports it.
  if (schema.default !== undefined && !isFileField(field)) {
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
      report(key, PLANNED_KEYS.has(key) ? "not supported yet" : `unknown key; a form has ${[...FORM_KEYS].join(", ")}`);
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
