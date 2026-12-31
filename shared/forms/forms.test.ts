import { describe, expect, test } from "bun:test";
import path from "node:path";
import { validateJsonSchema } from "@src/utils/jsonSchema";
import {
  checkForm,
  errorCell,
  errorFieldKey,
  evaluateForm,
  type FormError,
  fileRules,
  formDataSchema,
  formFields,
  formState,
  layoutItems,
  MAX_FORM_DATA_KB,
  matchesAccept,
  normalizeForm,
  prefill,
  readFileEntries,
  settleLayout,
  tableColumns,
  tableRows,
  taskFiles,
} from ".";
import formSchema from "./spec/form.schema.json";

/** A file in `spec/cases`: one form and how it treats several inputs. */
interface CaseFile {
  description: string;
  form: unknown;
  cases: {
    name: string;
    input: unknown;
    complete?: boolean;
    outcome?: string;
    data?: unknown;
    errors: FormError[];
  }[];
  /** The prefilled values and hints of the form. */
  prefill?: { values: Record<string, unknown>; hints: Record<string, string> };
  /** The layout as shown (`layoutItems`). */
  layout?: unknown[];
}

const caseFiles = [...new Bun.Glob("*.json").scanSync(path.join(import.meta.dir, "spec/cases"))].sort();

for (const file of caseFiles) {
  const content = (await Bun.file(path.join(import.meta.dir, "spec/cases", file)).json()) as CaseFile;
  describe(`spec/cases/${file}`, () => {
    for (const c of content.cases) {
      test(c.name, () => {
        const result = evaluateForm(normalizeForm(content.form)!, c.input, {
          complete: c.complete,
          outcome: c.outcome,
        });
        expect(result.errors).toEqual(c.errors);
        expect(result.valid).toBe(c.errors.length === 0);
        if (c.data !== undefined) expect(result.data).toEqual(c.data as Record<string, unknown>);
      });
    }
    if (content.layout) {
      test("the layout as shown", () => {
        const spec = normalizeForm(content.form);
        expect(checkForm(content.form)).toEqual([]);
        expect(layoutItems(spec, formFields(spec))).toEqual(content.layout as never);
      });
    }
    if (content.prefill) {
      test("prefilled values and hints", () => {
        expect(prefill(normalizeForm(content.form))).toEqual(content.prefill!);
      });
    }
  });
}

const form = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  version: 1,
  schema: { type: "object", properties, ...extra },
});
const messages = (value: unknown) => checkForm(value).map((p) => `${p.path}: ${p.message}`);

describe("evaluateForm", () => {
  test("refuses an answer above the size limit", () => {
    const spec = normalizeForm(form({ note: { type: "string" } }))!;
    const { errors } = evaluateForm(spec, { note: "x".repeat(MAX_FORM_DATA_KB * 1024) });
    expect(errors).toEqual([{ path: "", code: "tooLarge", params: { limit: MAX_FORM_DATA_KB } }]);
  });

  test("does not match a pattern against very long texts", () => {
    const spec = normalizeForm(form({ code: { type: "string", pattern: "^(a+)+$" } }))!;
    const { errors } = evaluateForm(spec, { code: `${"a".repeat(5000)}!` });
    expect(errors.map((e) => e.code)).toEqual(["maxLength"]);
  });

  test("reads only own properties of the input and never sets a prototype", () => {
    const spec = normalizeForm({
      type: "object",
      properties: JSON.parse('{"toString":{"type":"string"},"__proto__":{"type":"string"}}'),
    })!;
    const { data, errors } = evaluateForm(spec, JSON.parse('{"__proto__":{"admin":true}}'));
    expect(errors).toEqual([]);
    expect(Object.keys(data)).toEqual(["toString"]);
    expect((data as { admin?: boolean }).admin).toBeUndefined();
  });

  test("error paths are JSON pointers that lead back to the field", () => {
    const spec = normalizeForm(form({ "a/b~c": { type: "string" } }, { required: ["a/b~c"] }))!;
    const [error] = evaluateForm(spec, {}).errors;
    expect(error!.path).toBe("/a~1b~0c");
    expect(errorFieldKey(error!)).toBe("a/b~c");
    expect(errorFieldKey({ path: "", code: "tooLarge" })).toBeNull();
  });

  test("errorCell finds the row and column of a refused cell", () => {
    expect(errorCell({ path: "/rows/2/a~1b", code: "required" })).toEqual({ key: "rows", row: 2, column: "a/b" });
    expect(errorCell({ path: "/rows/0", code: "type" })).toEqual({ key: "rows", row: 0, column: null });
    expect(errorCell({ path: "/rows", code: "minItems" })).toBeNull();
    expect(errorCell({ path: "/rows/x", code: "type" })).toBeNull();
  });
});

describe("normalizeForm and formFields", () => {
  test("wraps a plain JSON Schema and keeps a versioned form", () => {
    const schema = { type: "object", properties: {} };
    expect(normalizeForm(schema)).toEqual({ version: 1, schema });
    expect(normalizeForm({ version: 1, schema })).toEqual({ version: 1, schema });
    expect(normalizeForm(null)).toBeNull();
    expect(normalizeForm(undefined)).toBeNull();
  });

  test("maps properties to field kinds", () => {
    const spec = normalizeForm({
      type: "object",
      required: ["a"],
      properties: {
        a: { type: "string", title: "Cost center" },
        b: { type: "string", maxLength: 2000 },
        c: { type: "string", multiline: true },
        d: { type: "string", format: "date-time" },
        e: { type: "array", items: { anyOf: [{ const: 1, title: "One" }] } },
        f: { type: "array", items: { type: "string" } },
        g: { type: ["string", "null"] },
      },
    });
    const fields = formFields(spec);
    expect(fields.map((f) => [f.key, f.kind, f.required])).toEqual([
      ["a", "text", true],
      ["b", "textarea", false],
      ["c", "textarea", false],
      ["d", "datetime", false],
      ["e", "multiselect", false],
      ["f", "unsupported", false],
      ["g", "unsupported", false],
    ]);
    expect(fields[0]!.label).toBe("Cost center");
    expect(fields[4]!.options).toEqual([{ value: 1, label: "One" }]);
    expect(formFields(null)).toEqual([]);
    expect(formFields({ version: 1, schema: { type: "string" } })).toEqual([]);
  });
});

describe("checkForm", () => {
  test("accepts the forms of the spec cases", async () => {
    for (const name of ["fields", "files", "initial", "layout", "locked-columns", "rules", "table"]) {
      const { form } = (await Bun.file(path.join(import.meta.dir, `spec/cases/${name}.json`)).json()) as CaseFile;
      expect(checkForm(form)).toEqual([]);
    }
    expect(checkForm({ type: "object", properties: { a: { type: "string" } } })).toEqual([]);
  });

  test("reports unknown versions and unknown keys", () => {
    expect(messages({ version: 2, schema: {} })).toEqual(["version: unknown version 2; use 1"]);
    expect(messages({ ...form({}), rules: {}, colour: "red" })).toEqual([
      "colour: unknown key; a form has version, schema, initial, rules, checks, layout",
    ]);
    expect(messages({ version: 1 })[0]).toStartWith("schema: missing");
    expect(messages([])).toEqual([": a form must be an object"]);
  });

  test("checks the shape of initial, not whether its values fit", () => {
    const fields = { a: { type: "number" }, f: { type: "object", format: "file" } };
    expect(messages({ ...form(fields), initial: { a: "ca. 5" } })).toEqual([]);
    expect(messages({ ...form(fields), initial: [] })).toEqual([
      "initial: must be an object with one value per field key",
    ]);
    expect(messages({ ...form(fields), initial: { b: 1, f: "x", a: { n: 1 } } })).toEqual([
      "initial.b: is not a field of the form",
      "initial.f: file fields cannot be prefilled",
      "initial.a: must be a text, a number, a yes/no, or a list",
    ]);
  });

  test("reports unsupported types, keywords and formats", () => {
    const found = messages(
      form({
        obj: { type: "object" },
        list: { type: "array", items: { type: "string" } },
        n: { type: "number", multiline: true },
        t: { type: "string", format: "time" },
      }),
    );
    expect(found).toHaveLength(4);
    expect(found[0]).toContain('schema.properties.obj: this field type is not supported (type "object")');
    expect(found[1]).toContain("schema.properties.list: this field type is not supported");
    expect(found[2]).toContain('"multiline" is not supported here');
    expect(found[3]).toContain('unknown format "time"');
  });

  test("reports mistakes in choices, defaults, patterns and required", () => {
    const found = messages(
      form(
        {
          empty: { enum: [] },
          twice: { enum: ["a", "a"] },
          mixed: { enum: ["a", null] },
          def: { enum: ["a"], default: "b" },
          num: { type: "number", default: "1" },
          re: { type: "string", pattern: "(" },
          long: { type: "string", pattern: "a".repeat(201) },
          step: { type: "number", multipleOf: 0 },
        },
        { required: ["missing"] },
      ),
    );
    expect(found.map((m) => m.split(":")[0])).toEqual([
      "schema.required",
      "schema.properties.empty",
      "schema.properties.twice",
      "schema.properties.mixed",
      "schema.properties.def",
      "schema.properties.num",
      "schema.properties.re",
      "schema.properties.long",
      "schema.properties.step",
    ]);
  });

  test("reports mistakes in file fields", () => {
    const file = { type: "object", format: "file" };
    const found = messages(
      form({
        size: { ...file, maxSizeMb: 51 },
        accept: { ...file, accept: ["image/*"] },
        preset: { ...file, default: {} },
        many: { type: "array", items: file, maxItems: 51 },
        few: { type: "array", items: file, minItems: 21 },
        inner: { type: "array", items: { ...file, title: "x" } },
      }),
    );
    expect(found.map((m) => m.split(":")[0])).toEqual([
      "schema.properties.size",
      "schema.properties.accept",
      "schema.properties.preset",
      "schema.properties.many",
      "schema.properties.few",
      "schema.properties.inner.items",
    ]);
  });

  test("reports mistakes in table fields", () => {
    const table = (items: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      form({ rows: { type: "array", items: { type: "object", ...items }, ...extra } });
    expect(messages(table({ properties: { a: { type: "string" } }, required: ["a"] }, { maxItems: 5 }))).toEqual([]);
    expect(messages(table({ properties: {} }))).toEqual([
      'schema.properties.rows.items.properties: a table has 1 to 30 columns; write it as { type: "array", items: { type: "object", required?: [...], properties: { <column>: { type: "string" }, ... } } }',
    ]);
    expect(
      messages(
        table({
          properties: {
            a: { type: "number", multiline: true },
            b: { type: "array", items: { type: "object", properties: { c: { type: "string" } } } },
            f: { type: "object", format: "file" },
          },
          required: ["x"],
          title: "Rows",
        }),
      ),
    ).toEqual([
      'schema.properties.rows.items: "title" is not supported here; allowed: type, properties, required',
      'schema.properties.rows.items.required: "x" is not a column of the table',
      'schema.properties.rows.items.properties.a: "multiline" is not supported here; allowed: type, title, description, default, minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, readOnly, hidden',
      "schema.properties.rows.items.properties.b: a column holds a single value: no multiple choice, no files, no tables",
      "schema.properties.rows.items.properties.f: a column holds a single value: no multiple choice, no files, no tables",
    ]);
    expect(messages(table({ properties: { a: { type: "string" } } }, { maxItems: 501, default: [] }))).toEqual([
      'schema.properties.rows: "default" is not supported here; allowed: type, title, description, items, minItems, maxItems',
      'schema.properties.rows: "maxItems" of a table must be between 1 and 500',
    ]);
  });

  test("reports mistakes in hidden and read-only columns", () => {
    const table = (properties: Record<string, unknown>, required: string[] = []) =>
      form({ rows: { type: "array", items: { type: "object", properties, required } } });
    const name = { type: "string" };
    expect(messages(table({ id: { type: "integer", hidden: true }, name }))).toEqual([]);
    expect(messages(table({ id: { type: "integer", hidden: "yes" }, name }))).toEqual([
      'schema.properties.rows.items.properties.id: "hidden" must be true or false',
    ]);
    expect(messages(table({ id: { type: "integer", hidden: true } }))).toEqual([
      "schema.properties.rows.items.properties: at least one column must be shown, not hidden",
    ]);
    const readOnly = { id: { type: "integer", readOnly: true }, name };
    expect(messages(table(readOnly, ["id"]))).toEqual([
      "schema.properties.rows.items.properties.id: a hidden or read-only column cannot be required: the person could not fill it in",
    ]);
    expect(messages({ ...table(readOnly), rules: { "rows[].id": { value: "1" } } })).toEqual([
      "rules.rows[].id: a hidden or read-only column holds its prefilled value, so it cannot have rules",
    ]);
    // Only for columns, not for fields of the form.
    expect(messages(form({ note: { type: "string", hidden: true } }))[0]).toStartWith(
      'schema.properties.note: "hidden" is not supported here',
    );
  });

  test("a table with locked columns refuses new rows when none may be added", () => {
    const properties = { state: { type: "string", readOnly: true, default: "new" }, note: { type: "string" } };
    const spec = (addRows: boolean) =>
      normalizeForm({
        ...form({ rows: { type: "array", items: { type: "object", properties } } }),
        layout: [{ type: "group", title: "Rows", items: [{ type: "field", key: "rows", addRows }] }],
      })!;
    const input = { rows: [{ state: "new", note: "x" }] };
    const locked = [{ path: "/rows/0", code: "locked" as const }];
    expect(evaluateForm(spec(true), input)).toEqual({ valid: true, data: input, errors: [] });
    expect(evaluateForm(spec(false), input).errors).toEqual(locked);
    expect(evaluateForm(spec(true), { rows: [{ state: "done" }] }).errors).toEqual(locked);
  });

  test("limits the number of fields", () => {
    const properties = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`f${i}`, { type: "string" }]));
    expect(messages(form(properties))).toEqual(["schema.properties: a form has at most 100 fields, this one has 101"]);
  });
});

describe("files", () => {
  const spec = normalizeForm(
    form({
      one: { type: "object", format: "file", accept: " image/* ", maxSizeMb: 5 },
      many: { type: "array", maxItems: 3, items: { type: "object", format: "file" } },
      note: { type: "string" },
    }),
  )!;

  test("fileRules applies the defaults", () => {
    const [one, many] = formFields(spec);
    expect(fileRules(one!)).toEqual({ accept: "image/*", maxSizeMb: 5, maxFiles: 1 });
    expect(fileRules(many!)).toEqual({ accept: null, maxSizeMb: 20, maxFiles: 3 });
  });

  test("formDataSchema describes the file objects", () => {
    const { properties } = formDataSchema(spec) as { properties: Record<string, Record<string, unknown>> };
    const file = ["path", "name", "mimeType", "size"];
    expect(Object.keys(properties.one!.properties as object)).toEqual(file);
    expect(Object.keys((properties.many!.items as { properties: object }).properties)).toEqual(file);
    expect(properties.note).toEqual({ type: "string" });
  });

  test("matchesAccept knows MIME types, wildcards, and extensions", () => {
    expect(matchesAccept(null, "application/pdf", "a.pdf")).toBe(true);
    expect(matchesAccept("", "application/pdf", "a.pdf")).toBe(true);
    expect(matchesAccept("image/*", "image/jpeg", "a.jpg")).toBe(true);
    expect(matchesAccept("image/*", "application/pdf", "a.pdf")).toBe(false);
    expect(matchesAccept("image/*, application/pdf", "application/pdf", "a.pdf")).toBe(true);
    expect(matchesAccept(".CSV", "text/plain", "data.csv")).toBe(true);
  });
});

describe("layout", () => {
  const fields = { amount: { type: "number" }, note: { type: "string" } };

  test("checkForm reports unknown and repeated fields, unknown blocks, and bad visibility rules", () => {
    expect(
      messages({
        ...form(fields),
        layout: [
          "amount",
          { type: "field", key: "amount" },
          "missing",
          { type: "image", src: "x" },
          { type: "markdown", text: "x", visible: "data.missing" },
          { type: "group", title: "", items: "note" },
        ],
      }),
    ).toEqual([
      'layout[1].key: the field "amount" is placed twice',
      'layout[2]: "missing" is not a field of the form',
      expect.stringContaining('layout[3]: unknown entry (type "image"); use a field key, or a block'),
      "layout[5].title: must be a non-empty text",
      "layout[5].items: must be a list",
      'layout[4].visible: data.missing: "missing" is not a field of the form',
    ] as never);
  });

  test("checkForm checks columns, files, and tables", () => {
    expect(
      messages({
        ...form(fields),
        layout: [
          { type: "columns", widths: [1], items: [["amount"], ["note"]] },
          { type: "files", files: [{ name: "x" }] },
          { type: "files" },
          { type: "table", rows: [1, 2], columns: [] },
          { type: "table", rows: "{{steps.a.result}}", columns: [{ key: "a", label: "A" }] },
        ],
      }),
    ).toEqual([
      "layout[0].widths: must be one number per column, each above 0 and at most 12, e.g. [1, 2]",
      "layout[1].files: must be a path, a file object ({ path, name? }), a list of them, or a template that yields one",
      "layout[2].files: missing; name the files to show",
      "layout[3].rows: must be a list of objects, or a template that yields one",
      "layout[3].columns: a table has 1 to 30 columns",
      "layout[4].columns: must be a list of keys, or of { key, title? }",
    ]);
  });

  test("checkForm accepts row options only at table fields", () => {
    const fields = {
      rows: { type: "array", items: { type: "object", properties: { a: { type: "string" } } } },
      note: { type: "string" },
    };
    expect(
      messages({ ...form(fields), layout: [{ type: "field", key: "rows", addRows: false, removeRows: true }] }),
    ).toEqual([]);
    expect(
      messages({
        ...form(fields),
        layout: [
          { type: "field", key: "rows", addRows: "no" },
          { type: "field", key: "note", removeRows: false },
        ],
      }),
    ).toEqual(["layout[0].addRows: must be true or false", "layout[1].removeRows: only a table field has rows"]);
  });

  test("checkForm limits the nesting", () => {
    let items: unknown[] = ["amount"];
    for (let i = 0; i < 5; i++) items = [{ type: "group", title: `g${i}`, items }];
    expect(messages({ ...form(fields), layout: items })).toEqual([
      "layout[0].items[0].items[0].items[0].items[0]: groups and columns nest at most 4 deep",
    ]);
  });

  test("layoutItems without a layout lists the fields, and drops what a saved form cannot hold", () => {
    const spec = normalizeForm(form(fields))!;
    expect(layoutItems(spec, formFields(spec))).toEqual(["amount", "note"]);
    const odd = { ...spec, layout: ["note", "note", "gone", { type: "image" }] } as never;
    expect(layoutItems(odd, formFields(spec))).toEqual(["note", "amount"]);
    // Only the given fields: a hidden field is not shown, even when placed.
    expect(layoutItems(odd, formFields(spec).slice(1))).toEqual(["note"]);
  });

  test("readFileEntries reads paths, file objects, lists, and resolved templates", () => {
    expect(readFileEntries("uploads/a.jpg")).toEqual([{ path: "uploads/a.jpg", name: null }]);
    expect(readFileEntries('[{"path":"a.jpg","name":"A","size":3},"b.png"]')).toEqual([
      { path: "a.jpg", name: "A" },
      { path: "b.png", name: null },
    ]);
    expect(readFileEntries('{"path":"a.jpg"}')).toEqual([{ path: "a.jpg", name: null }]);
    expect(readFileEntries("")).toEqual([]);
    expect(readFileEntries("[1]")).toBeNull();
    expect(readFileEntries("[broken")).toBeNull();
  });

  test("settleLayout turns resolved table rows into lists, also in groups and columns", () => {
    const layout = [
      { type: "group", title: "G", items: [{ type: "table", rows: '[{"a":1}]' }] },
      { type: "columns", items: [[{ type: "table", rows: "" }], []] },
    ];
    expect(settleLayout(layout)).toEqual({
      ok: true,
      layout: [
        { type: "group", title: "G", items: [{ type: "table", rows: [{ a: 1 }] }] },
        { type: "columns", items: [[{ type: "table", rows: [] }], []] },
      ],
    });
    expect(settleLayout([{ type: "table", rows: "not a list" }])).toEqual({
      ok: false,
      problems: [{ path: "layout[0].rows", message: "must be a list of objects" }],
    });
  });

  test("tableColumns falls back to the keys of the first row; taskFiles keeps task files only", () => {
    expect(tableColumns({ type: "table", rows: [{ a: 1, b: 2 }, { c: 3 }] })).toEqual([
      { key: "a", title: "a" },
      { key: "b", title: "b" },
    ]);
    expect(tableRows({ type: "table", rows: [{ a: 1 }, 2, null] })).toEqual([{ a: 1 }]);
    const file = { id: "f1", name: "a.jpg", mimeType: "image/jpeg", size: 3 };
    expect(taskFiles({ type: "files", files: [file, "uploads/b.jpg"] })).toEqual([file]);
  });
});

describe("independence", () => {
  test("imports nothing from outside this directory but the expression parser and the template functions", async () => {
    const allowed = /^(\.\/|\.$|subscript\/justin$|\.\.\/templateFunctions$)/;
    for (const file of new Bun.Glob("**/*.ts").scanSync(import.meta.dir)) {
      if (file.endsWith(".test.ts")) continue;
      const source = await Bun.file(path.join(import.meta.dir, file)).text();
      for (const [, specifier] of source.matchAll(/from\s+"([^"]+)"/g)) {
        expect({ file, specifier, ok: allowed.test(specifier!) }).toEqual({ file, specifier: specifier!, ok: true });
      }
    }
  });

  /** The published schema with its `$ref`s written out (the test validator ignores `$ref`), nested a few levels. */
  const expanded = (() => {
    const defs = (formSchema as { $defs: Record<string, unknown> }).$defs;
    const expand = (node: unknown, depth: number): unknown => {
      if (Array.isArray(node)) return node.map((n) => expand(n, depth));
      if (!node || typeof node !== "object") return node;
      const ref = (node as { $ref?: string }).$ref;
      if (ref) return depth > 6 ? {} : expand(defs[ref.replace("#/$defs/", "")], depth + 1);
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, k === "$defs" ? v : expand(v, depth)]));
    };
    return expand(formSchema, 0) as Record<string, unknown>;
  })();

  test("the published JSON Schema agrees with checkForm", async () => {
    for (const name of ["fields", "files", "initial", "layout", "locked-columns", "rules", "table"]) {
      const { form } = (await Bun.file(path.join(import.meta.dir, `spec/cases/${name}.json`)).json()) as CaseFile;
      expect(validateJsonSchema(expanded, form).valid).toBe(true);
    }
    const wrong = [
      form({ a: { type: "object" } }),
      form({ a: { type: "number", multiline: true } }),
      form({ a: { type: "string", format: "time" } }),
      { version: 2, schema: { properties: {} } },
      { ...form({ a: { type: "string" } }), rules: { a: { hidden: "true" } } },
      { ...form({}), checks: [{ assert: "true" }] },
      { ...form({}), layout: [{ type: "columns", items: [["a"]] }] },
      { ...form({}), layout: [{ type: "notice", tone: "danger", text: "x" }] },
      form({ t: { type: "array", items: { type: "object", properties: { f: { type: "object", format: "file" } } } } }),
      form({ t: { type: "array", items: { type: "object", title: "Row", properties: { a: { type: "string" } } } } }),
    ];
    for (const value of wrong) {
      expect(checkForm(value)).not.toEqual([]);
      expect(validateJsonSchema(expanded, value).valid).toBe(false);
    }
  });
});

describe("rules", () => {
  const fields = {
    a: { type: "number" },
    b: { type: "number" },
    t: { type: "array", items: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } } } },
  };
  const rule = (text: string) => messages({ ...form(fields), rules: { a: { visible: text } } });

  test("refuses assignments, functions, method calls, and other operators", () => {
    expect(rule("data.b = 1")).toEqual(['rules.a.visible: "=" assigns a value; use "==" to compare']);
    expect(rule("data.b += 1")[0]).toContain("rules can only read values");
    expect(rule("sum(data.t, r => r.x) > 1")[0]).toContain("functions cannot be defined here");
    expect(rule("data.t.map(r)")[0]).toContain("methods cannot be called");
    expect(rule("'x'.repeat(9)")[0]).toContain("methods cannot be called");
    expect(rule("constructor")[0]).toContain('unknown name "constructor"');
    expect(rule("eval('1')")[0]).toContain('"eval" is no function');
    expect(rule("typeof data.b")[0]).toContain('"typeof" is not supported');
    expect(rule("{{data.b}} > 1")[0]).toContain("rules are no templates");
    expect(rule("data")[0]).toContain("use data.<field>");
    expect(rule("data[data.b]")[0]).toContain("name the field");
    expect(rule("x".repeat(501))[0]).toContain("at most 500 characters");
  });

  test("accepts the positive list", () => {
    for (const text of [
      "data.b > 1 && !(data.b == 2) || data.b != null",
      "data['b'] ?? 0",
      "data.b ? 1 : -2",
      "[1, 2][0] + data.b * 2 / 3 % 4 - 1",
      "contains(['x', 'y'], 'x') && round(sum(data.t, 'x'), 2) >= 0",
      "data.t[0].x == 1 && data.t?.[0]?.x === 1",
      "today() != ''",
    ]) {
      expect({ text, problems: rule(text) }).toEqual({ text, problems: [] });
    }
  });

  test("checks names, fields, and columns", () => {
    expect(rule("data.missing > 1")).toEqual(['rules.a.visible: data.missing: "missing" is not a field of the form']);
    expect(rule("outcome == 'x'")[0]).toContain('"outcome" is only known in "required"');
    expect(rule("row.x > 1")[0]).toContain('"row" is only known in rules of table columns');
    expect(messages({ ...form(fields), rules: { "t[].x": { required: "row.z > 1" } } })).toEqual([
      'rules.t[].x.required: row.z: "z" is not a column of "t"',
    ]);
    expect(messages({ ...form(fields), rules: { "t[].x": { visible: "true" } } })[0]).toContain(
      "cannot be shown by a rule",
    );
    expect(messages({ ...form(fields), rules: { "t[].z": {} } })[0]).toContain('"z" is not a column of "t"');
    expect(messages({ ...form(fields), rules: { t: { value: "[]" } } })[0]).toContain(
      "only a field with a single value",
    );
    expect(messages({ ...form(fields), rules: { c: {} } })[0]).toContain('"c" is not a field of the form');
    expect(messages({ ...form(fields), rules: { a: { hidden: "true" } } })[0]).toContain("unknown rule");
    expect(messages({ ...form(fields), checks: [{ assert: "true", message: "", fields: ["c"] }] })).toEqual([
      "checks[0].message: must be a non-empty text, shown when the check fails",
      "checks[0].fields: must be a list of field keys",
    ]);
    expect(
      messages({ ...form(fields), layout: [{ type: "columns", visible: "true", items: [["a"], ["b"]] }] })[0],
    ).toContain('"visible" is not supported in a columns block');
    expect(messages({ ...form(fields), initial: { a: 1 }, rules: { a: { value: "1" } } })).toEqual([
      "initial.a: the field is computed (rules.a.value), so it cannot be prefilled",
    ]);
  });

  test("refuses rules that depend on each other", () => {
    expect(messages({ ...form(fields), rules: { a: { value: "data.b" }, b: { visible: "data.a > 1" } } })).toEqual([
      "rules.a: these fields' value or visibility depend on each other: a → b → a",
    ]);
    expect(messages({ ...form(fields), rules: { a: { value: "data.a + 1" } } })[0]).toContain("a → a");
    expect(
      messages({ ...form(fields), layout: [{ type: "group", title: "G", visible: "data.a > 1", items: ["a"] }] })[0],
    ).toContain("a → a");
    expect(
      messages({ ...form(fields), rules: { "t[].x": { value: "row.y" }, "t[].y": { value: "row.x" } } })[0],
    ).toContain("the computed columns read each other: x → y → x");
    expect(
      messages({ ...form(fields), rules: { "t[].x": { value: "data.a" }, a: { value: "sum(data.t, 'x')" } } })[0],
    ).toContain("depend on each other");
  });

  test("evaluates in dependency order, whatever the field order", () => {
    const spec = normalizeForm({
      ...form({ c: { type: "number" }, b: { type: "number" }, a: { type: "number" } }),
      rules: { c: { value: "data.b * 2" }, b: { value: "data.a + 1" } },
    })!;
    expect(evaluateForm(spec, { a: 1 }).data).toEqual({ c: 4, b: 2, a: 1 });
  });

  test("a missing value reads as empty, a computed value that does not fit leaves the field empty", () => {
    const spec = normalizeForm({
      ...form({ a: { type: "number" }, n: { type: "integer" }, s: { enum: ["x"] }, p: { type: "string" } }),
      rules: {
        a: { value: "data.p.deep.er" },
        n: { value: "1 / 3" },
        s: { value: "'y'" },
        p: { visible: "data.a.b != 1" },
      },
    })!;
    expect(evaluateForm(spec, { p: "z" }).data).toEqual({ a: null, n: null, s: null, p: "z" });
  });

  test("does not run code or read inherited properties of the data", () => {
    const spec = normalizeForm({
      ...form({ a: { type: "string" }, b: { type: "string" } }),
      rules: { b: { value: "data.a.length + ' ' + data.a.toString + ' ' + data.a.constructor" } },
    })!;
    expect(evaluateForm(spec, { a: "abc" }).data.b).toBe("3 undefined undefined");
    expect(formState(spec, { a: "abc" }).computed).toEqual(new Set(["b"]));
  });
});
