import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import type { OutputSchemaShorthand } from "$shared/workflows";
import {
  emptyFormRow,
  FORM_FIELD_TYPES,
  type FormFieldRow,
  formRowsToSchema,
  isPlainKey,
  SHAPE_FIELD_TYPES,
  type ShapeFieldRow,
  schemaToFormRows,
  shapeRowsToShorthand,
  shorthandToShapeRows,
  validateFormRows,
  validateShapeRows,
} from "./fieldBuilder";

const row = (patch: Partial<FormFieldRow>): FormFieldRow => ({ ...emptyFormRow(), ...patch });

describe("form rows", () => {
  test("text formats and multiple choices survive a round trip", () => {
    const schema = {
      type: "object",
      properties: {
        mail: { type: "string", format: "email" },
        link: { type: "string", format: "uri" },
        at: { type: "string", format: "date-time" },
        tags: { type: "array", items: { type: "string", enum: ["a", "b"] } },
        sizes: { type: "array", items: { type: "string", anyOf: [{ const: "s", title: "Small" }] } },
      },
    };
    const result = schemaToFormRows(schema);
    if (!result.ok) throw new Error(result.reason);
    expect(result.rows.map((r) => r.type)).toEqual(["email", "url", "datetime", "multiselect", "multiselect"]);
    expect(formRowsToSchema(result.rows)).toEqual(schema);
  });

  test("keeps the versioned notation and leaves what it cannot edit to JSON", () => {
    const schema = { type: "object", properties: { n: { type: "number" } } };
    const result = schemaToFormRows({ version: 1, schema });
    if (!result.ok) throw new Error(result.reason);
    expect(formRowsToSchema(result.rows, true)).toEqual({ version: 1, schema });
    expect(schemaToFormRows({ version: 1, schema, checks: [] }).ok).toBe(false);
    expect(schemaToFormRows({ version: 2, schema }).ok).toBe(false);
    expect(schemaToFormRows({ version: 1 }).ok).toBe(false);
  });

  test("file fields survive a round trip", () => {
    const schema = {
      type: "object",
      properties: {
        id: { type: "object", format: "file", title: "ID card", accept: "image/*", maxSizeMb: 5 },
        receipts: { type: "array", maxItems: 10, items: { type: "object", format: "file", accept: ".csv" } },
        any: { type: "array", items: { type: "object", format: "file" } },
      },
      required: ["receipts"],
    };
    const result = schemaToFormRows(schema);
    if (!result.ok) throw new Error(result.reason);
    expect(result.rows.map((r) => r.type)).toEqual(["file", "files", "files"]);
    expect(formRowsToSchema(result.rows)).toEqual(schema);

    const file = { type: "object", format: "file" };
    for (const node of [
      { ...file, multiline: true },
      { type: "object" },
      { type: "array", items: file, minItems: 2 },
      { type: "array", items: { ...file, title: "x" } },
    ]) {
      expect(schemaToFormRows({ properties: { a: node } }).ok).toBe(false);
    }
    expect(validateFormRows([row({ key: "a", type: "file", maxSizeMb: "51" })])).toContain("50");
    expect(validateFormRows([row({ key: "a", type: "files", maxFiles: "1.5" })])).toContain("50");
  });

  test("empty schema means no rows and back", () => {
    expect(schemaToFormRows(undefined)).toEqual({ ok: true, rows: [] });
    expect(formRowsToSchema([])).toBeUndefined();
    expect(formRowsToSchema([row({ key: " " })])).toBeUndefined();
  });

  test("maps every field type to what the portal renders", () => {
    const schema = formRowsToSchema([
      row({ key: "note", type: "textarea", label: "Note", required: true }),
      row({ key: "due", type: "date", description: "When" }),
      row({ key: "count", type: "integer", default: "3" }),
      row({ key: "ok", type: "boolean", default: "true" }),
      row({
        key: "size",
        type: "select",
        options: [
          { value: "s", label: "" },
          { value: "m", label: "" },
        ],
      }),
      row({
        key: "tier",
        type: "select",
        options: [
          { value: "a", label: "Gold" },
          { value: "b", label: "" },
        ],
      }),
    ]);
    expect(schema).toEqual({
      type: "object",
      properties: {
        note: { type: "string", multiline: true, title: "Note" },
        due: { type: "string", format: "date", description: "When" },
        count: { type: "integer", default: 3 },
        ok: { type: "boolean", default: true },
        size: { type: "string", enum: ["s", "m"] },
        tier: { type: "string", anyOf: [{ const: "a", title: "Gold" }, { const: "b" }] },
      },
      required: ["note"],
    });
    // Property order is kept (it is the portal's render order).
    expect(Object.keys((schema as { properties: object }).properties)).toEqual([
      "note",
      "due",
      "count",
      "ok",
      "size",
      "tier",
    ]);
  });

  test("hand-written schemas within the supported subset load as rows", () => {
    const result = schemaToFormRows({
      properties: { a: { type: "string" }, b: { enum: ["x", "y"], default: "x" } },
      required: ["a"],
    });
    expect(result).toEqual({
      ok: true,
      rows: [
        row({ key: "a", required: true }),
        row({
          key: "b",
          type: "select",
          default: "x",
          options: [
            { value: "x", label: "" },
            { value: "y", label: "" },
          ],
        }),
      ],
    });
  });

  test("anything the rows cannot represent falls back", () => {
    const fails = [
      [],
      { type: "array" },
      { type: "object", additionalProperties: false },
      { properties: { a: { type: "object" } } },
      { properties: { a: { type: "array", items: { type: "string" } } } },
      { properties: { a: { type: "string", pattern: "^x" } } },
      { properties: { a: { type: "string", maxLength: 300 } } },
      { properties: { a: { type: "string", format: "time" } } },
      { properties: { a: { enum: [1, 2] } } },
      { properties: { a: { oneOf: [{ const: "x" }] } } },
      { properties: { a: { type: "number", default: "1" } } },
      { properties: {}, required: ["missing"] },
    ];
    for (const schema of fails) expect(schemaToFormRows(schema).ok).toBe(false);
  });

  test("rows -> schema -> rows round-trips", () => {
    const optionArb = fc.record({
      value: fc.string({ minLength: 1, maxLength: 5 }),
      label: fc.string({ maxLength: 5 }),
    });
    const rowArb = fc
      .record({
        type: fc.constantFrom(...FORM_FIELD_TYPES),
        label: fc.string({ maxLength: 8 }),
        description: fc.string({ maxLength: 8 }),
        required: fc.boolean(),
        options: fc.uniqueArray(optionArb, { minLength: 1, maxLength: 4, selector: (o) => o.value }),
        defaultPick: fc.boolean(),
        num: fc.integer({ min: -100, max: 100 }),
        text: fc.string({ minLength: 1, maxLength: 6 }),
      })
      .map((r): Omit<FormFieldRow, "key"> => {
        const base = {
          type: r.type,
          label: r.label,
          description: r.description,
          required: r.required,
          options: [] as FormFieldRow["options"],
          accept: "",
          maxSizeMb: "",
          maxFiles: "",
          columns: [] as FormFieldRow[],
          rules: { visible: "", required: "", value: "" },
        };
        if (r.type === "table") {
          return { ...base, default: "", columns: [row({ key: "c", type: "number", required: r.required })] };
        }
        if (r.type === "file") return { ...base, default: "", accept: "image/*" };
        if (r.type === "files") return { ...base, default: "", maxSizeMb: "5", maxFiles: "3" };
        if (r.type === "multiselect") return { ...base, default: "", options: r.options };
        if (!r.defaultPick) return { ...base, default: "", options: r.type === "select" ? r.options : [] };
        switch (r.type) {
          case "datetime":
            return { ...base, default: "" };
          case "number":
          case "integer":
            return { ...base, default: String(r.num) };
          case "boolean":
            return { ...base, default: r.num % 2 === 0 ? "true" : "false" };
          case "select":
            return { ...base, options: r.options, default: r.options[0]!.value };
          default:
            return { ...base, default: r.text };
        }
      });
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.tuple(fc.stringMatching(/^[a-z]{1,6}$/), rowArb), { selector: ([k]) => k, maxLength: 5 }),
        (entries) => {
          const rows = entries.map(([key, r]) => ({ key, ...r }));
          expect(validateFormRows(rows)).toBeNull();
          const back = schemaToFormRows(formRowsToSchema(rows));
          expect(back).toEqual({ ok: true, rows });
        },
      ),
    );
  });

  test("a table's columns survive a round trip, and a column must hold a single value", () => {
    const schema = {
      type: "object",
      properties: {
        bookings: {
          type: "array",
          title: "Bookings",
          items: {
            type: "object",
            properties: {
              date: { type: "string", format: "date" },
              amount: { type: "number", title: "Amount" },
              side: { type: "string", anyOf: [{ const: "debit", title: "Debit" }] },
            },
            required: ["amount"],
          },
        },
      },
    };
    const result = schemaToFormRows(schema);
    if (!result.ok) throw new Error(result.reason);
    expect(result.rows[0]!.type).toBe("table");
    expect(result.rows[0]!.columns.map((c) => [c.key, c.type, c.required])).toEqual([
      ["date", "date", false],
      ["amount", "number", true],
      ["side", "select", false],
    ]);
    expect(formRowsToSchema(result.rows)).toEqual(schema);

    const table = (items: unknown, extra = {}) => ({ properties: { t: { type: "array", items, ...extra } } });
    for (const odd of [
      table({ type: "object", properties: { f: { type: "object", format: "file" } } }),
      table({ type: "object", properties: { m: { type: "array", items: { enum: ["a"] } } } }),
      table({ type: "object", properties: {} }),
      table({ type: "object", properties: { a: { type: "string" } } }, { maxItems: 3 }),
    ]) {
      expect(schemaToFormRows(odd).ok).toBe(false);
    }
  });

  test("validation of tables: at least one column, columns checked like fields", () => {
    expect(validateFormRows([row({ key: "t", type: "table" })])).toContain('"t"');
    expect(
      validateFormRows([row({ key: "t", type: "table", columns: [row({ key: "a" }), row({ key: "a" })] })]),
    ).toContain('"t.a"');
    expect(validateFormRows([row({ key: "t", type: "table", columns: [row({ key: "", label: "x" })] })])).toContain(
      '"t"',
    );
    expect(validateFormRows([row({ key: "t", type: "table", columns: [row({ key: "a" })] })])).toBeNull();
  });

  test("validation reports missing keys, duplicates, options, and defaults", () => {
    expect(validateFormRows([row({ key: "" })])).toBeNull();
    expect(validateFormRows([row({ key: "", label: "Note" })])).toContain("1");
    expect(validateFormRows([row({ key: "a" }), row({ key: "a" })])).toContain('"a"');
    expect(validateFormRows([row({ key: "a", type: "select" })])).not.toBeNull();
    expect(validateFormRows([row({ key: "a", type: "select", options: [{ value: "", label: "" }] })])).not.toBeNull();
    expect(
      validateFormRows([row({ key: "a", type: "select", default: "z", options: [{ value: "x", label: "" }] })]),
    ).not.toBeNull();
    expect(validateFormRows([row({ key: "a", type: "integer", default: "1.5" })])).not.toBeNull();
    expect(validateFormRows([row({ key: "a", type: "number", default: "x" })])).not.toBeNull();
    expect(validateFormRows([row({ key: "a", type: "number", default: "1.5" })])).toBeNull();
  });

  test("rules of fields and columns survive a round trip and force the versioned notation", () => {
    const form = {
      version: 1,
      schema: {
        type: "object",
        properties: {
          rows: {
            type: "array",
            items: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } } },
          },
          total: { type: "number" },
          note: { type: "string" },
        },
      },
      rules: {
        "rows[].b": { value: "row.a * 2", required: "row.a > 1" },
        total: { value: "sum(data.rows, 'b')" },
        note: { visible: "data.total > 5", required: "outcome == 'reject'" },
      },
    };
    const result = schemaToFormRows(form);
    if (!result.ok) throw new Error(result.reason);
    expect(result.rows[2]!.rules).toEqual({ visible: "data.total > 5", required: "outcome == 'reject'", value: "" });
    expect(result.rows[0]!.columns[1]!.rules.value).toBe("row.a * 2");
    expect(validateFormRows(result.rows)).toBeNull();
    expect(formRowsToSchema(result.rows)).toEqual(form);

    const plain = [row({ key: "a", type: "number", rules: { visible: "", required: "", value: "1 + 1" } })];
    expect(formRowsToSchema(plain)).toMatchObject({ version: 1, rules: { a: { value: "1 + 1" } } });
  });

  test("rules the rows cannot hold fall back to JSON", () => {
    const schema = { type: "object", properties: { a: { type: "string" }, f: { type: "object", format: "file" } } };
    expect(schemaToFormRows({ version: 1, schema, rules: { b: { visible: "true" } } }).ok).toBe(false);
    expect(schemaToFormRows({ version: 1, schema, rules: { f: { value: "1" } } }).ok).toBe(false);
    expect(schemaToFormRows({ version: 1, schema, rules: { a: { hidden: "true" } } }).ok).toBe(false);
    expect(schemaToFormRows({ version: 1, schema, rules: { a: { visible: 1 } } }).ok).toBe(false);
  });

  test("validation checks rules as typed and with the whole form", () => {
    const rules = (patch: Partial<FormFieldRow["rules"]>) => ({ visible: "", required: "", value: "", ...patch });
    expect(validateFormRows([row({ key: "a", rules: rules({ visible: "data.a = 1" }) })])).toContain('"=" assigns');
    expect(validateFormRows([row({ key: "a", rules: rules({ visible: "data.b > 1" }) })])).toContain(
      '"b" is not a field of the form',
    );
    expect(
      validateFormRows([
        row({ key: "a", type: "number", rules: rules({ value: "data.b" }) }),
        row({ key: "b", type: "number", rules: rules({ value: "data.a" }) }),
      ]),
    ).toContain("depend on each other");
  });

  test("isPlainKey accepts identifiers only", () => {
    expect(isPlainKey("note_1")).toBe(true);
    expect(isPlainKey("my-key")).toBe(false);
    expect(isPlainKey("1a")).toBe(false);
  });
});

describe("shape rows", () => {
  test("converts leaves, lists, nested objects, and lists of objects", () => {
    const shorthand: OutputSchemaShorthand = {
      id: "string",
      tags: ["string"],
      meta: { size: "number" },
      rows: [{ a: "any" }],
      raw: "object",
    };
    const result = shorthandToShapeRows(shorthand);
    expect(result).toEqual({
      ok: true,
      rows: [
        { key: "id", type: "string", array: false, children: [] },
        { key: "tags", type: "string", array: true, children: [] },
        {
          key: "meta",
          type: "object",
          array: false,
          children: [{ key: "size", type: "number", array: false, children: [] }],
        },
        { key: "rows", type: "object", array: true, children: [{ key: "a", type: "any", array: false, children: [] }] },
        { key: "raw", type: "object", array: false, children: [] },
      ],
    });
    if (result.ok) expect(shapeRowsToShorthand(result.rows)).toEqual(shorthand);
  });

  test("unrepresentable shorthands fall back", () => {
    expect(shorthandToShapeRows({ a: [["string"]] }).ok).toBe(false);
    expect(shorthandToShapeRows({ a: "datum" }).ok).toBe(false);
    expect(shorthandToShapeRows({ a: {} }).ok).toBe(false);
    expect(shorthandToShapeRows({ a: { b: "nope" } })).toMatchObject({
      ok: false,
      reason: expect.stringContaining('"a.b"'),
    });
  });

  test("no rows means no shorthand; keyless rows are skipped", () => {
    expect(shapeRowsToShorthand([])).toBeUndefined();
    expect(shapeRowsToShorthand([{ key: "", type: "string", array: false, children: [] }])).toBeUndefined();
  });

  test("rows -> shorthand -> rows round-trips", () => {
    const leaf = fc.record({ type: fc.constantFrom(...SHAPE_FIELD_TYPES), array: fc.boolean() });
    const { tree } = fc.letrec<{ tree: ShapeFieldRow[] }>((tie) => ({
      tree: fc
        .uniqueArray(
          fc.tuple(
            fc.stringMatching(/^[a-z]{1,5}$/),
            fc.oneof(
              { depthSize: "small", withCrossShrink: true },
              leaf.map((l) => ({ ...l, children: [] as ShapeFieldRow[] })),
              fc.record({ array: fc.boolean(), children: tie("tree") as fc.Arbitrary<ShapeFieldRow[]> }).map((o) => ({
                type: "object" as const,
                ...o,
              })),
            ),
          ),
          { selector: ([k]) => k, maxLength: 4 },
        )
        .map((entries) => entries.map(([key, r]) => ({ key, ...r }))),
    }));
    fc.assert(
      fc.property(tree, (rows) => {
        expect(validateShapeRows(rows)).toBeNull();
        const shorthand = shapeRowsToShorthand(rows);
        expect(shorthandToShapeRows(shorthand)).toEqual({ ok: true, rows });
      }),
    );
  });

  test("validation checks keys on every level", () => {
    const nested: ShapeFieldRow = {
      key: "meta",
      type: "object",
      array: false,
      children: [
        { key: "a", type: "string", array: false, children: [] },
        { key: "a", type: "string", array: false, children: [] },
      ],
    };
    expect(validateShapeRows([nested])).toContain('"meta.a"');
    expect(
      validateShapeRows([{ ...nested, children: [{ key: "", type: "string", array: false, children: [] }] }]),
    ).toBeNull();
    expect(
      validateShapeRows([{ ...nested, children: [{ key: "", type: "number", array: false, children: [] }] }]),
    ).toContain('"meta"');
  });
});
