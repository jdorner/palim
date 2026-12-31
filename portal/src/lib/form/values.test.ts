import { describe, expect, test } from "bun:test";
import { evaluateForm, formFields, normalizeForm, prefill } from "../../../../shared/forms";
import { carryOver, collectData, fromLocalDateTime, initialValues, newRow, toLocalDateTime } from "./values";

const form = normalizeForm({
  type: "object",
  required: ["costCenter", "amount"],
  properties: {
    costCenter: { type: "string", title: "Cost center" },
    amount: { type: "number" },
    count: { type: "integer", default: 2 },
    urgent: { type: "boolean" },
    size: {
      anyOf: [
        { const: 1, title: "Small" },
        { const: 2, title: "Large" },
      ],
    },
    at: { type: "string", format: "date-time" },
    tags: { type: "array", items: { enum: ["a", "b"] }, default: ["a"] },
    nested: { type: "object", default: { x: 1 } },
  },
})!;
const fields = formFields(form);
const preset = prefill(form).values;

describe("initialValues and collectData", () => {
  test("use prefilled values, parse numbers, and omit empty fields", () => {
    const values = initialValues(fields, preset);
    expect(values).toMatchObject({ costCenter: "", count: 2, urgent: false, size: "", at: "", tags: ["a"] });

    values.amount = "12.5";
    values.size = "2";
    expect(collectData(fields, values)).toEqual({ amount: 12.5, count: 2, urgent: false, size: 2, tags: ["a"] });
  });

  test("the collected data passes the shared check", () => {
    const values = { ...initialValues(fields, preset), costCenter: "CC-7", amount: 3, at: "2026-12-20T14:30" };
    const { errors, data } = evaluateForm(form, collectData(fields, values));
    expect(errors).toEqual([]);
    expect(data.nested).toEqual({ x: 1 });
  });
});

describe("files", () => {
  const file = { type: "object", format: "file" };
  const fileFields = formFields(
    normalizeForm({ type: "object", properties: { one: file, many: { type: "array", items: file } } }),
  );

  test("become references to their uploads", () => {
    const values = initialValues(fileFields);
    expect(values).toEqual({ one: [], many: [] });
    expect(collectData(fileFields, values)).toEqual({ many: [] });

    values.one = [{ key: "k1", id: "u1" }];
    // The second file is not uploaded yet, but counts as given.
    values.many = [
      { key: "k2", id: "u2" },
      { key: "k3", id: null },
    ];
    expect(collectData(fileFields, values)).toEqual({ one: { id: "u1" }, many: [{ id: "u2" }, { id: "k3" }] });
  });
});

describe("initial", () => {
  test("prefilled values fill the inputs in their input form", () => {
    const withInitial = normalizeForm({
      version: 1,
      schema: form.schema,
      initial: { costCenter: "CC-1", size: "2", at: "2026-12-20T13:30:00Z", amount: "ca. 5" },
    });
    const { values, hints } = prefill(withInitial);
    expect(initialValues(fields, values)).toMatchObject({
      costCenter: "CC-1",
      size: "2",
      count: 2,
      amount: "",
      at: toLocalDateTime("2026-12-20T13:30:00Z"),
    });
    expect(hints).toEqual({ amount: "ca. 5" });
  });
});

describe("carryOver", () => {
  test("keeps inputs of fields that still exist with the same type", () => {
    const afterForm = normalizeForm({
      type: "object",
      properties: {
        costCenter: { type: "string" },
        count: { type: "string" },
        extra: { type: "number", default: 1 },
      },
    });
    const after = formFields(afterForm);
    const values = { ...initialValues(fields, preset), costCenter: "CC-7", count: 5 };
    expect(carryOver(fields, after, values, prefill(afterForm).values)).toEqual({
      costCenter: "CC-7",
      count: "",
      extra: 1,
    });
  });
});

describe("tables with hidden and read-only columns", () => {
  const properties = {
    _id: { type: "integer", hidden: true },
    at: { type: "string", format: "date-time", readOnly: true },
    opened: { type: "boolean", readOnly: true },
    taken: { type: "boolean" },
  };
  const stock = (rows: Record<string, unknown>[]) =>
    normalizeForm({
      version: 1,
      schema: {
        type: "object",
        properties: { stock: { type: "array", items: { type: "object", properties } } },
      },
      initial: { stock: rows },
    })!;
  const before = stock([{ _id: 1, at: "2026-12-20T13:30:15.5Z" }, { _id: 2 }]);
  const stockFields = formFields(before);
  const entered = () => {
    const values = initialValues(stockFields, prefill(before).values);
    (values.stock as Record<string, unknown>[])[0]!.taken = true;
    return values;
  };

  test("prefilled and added rows pass the server's check", () => {
    const { errors, data } = evaluateForm(before, collectData(stockFields, entered()));
    expect(errors).toEqual([]);
    expect(data.stock).toMatchObject([{ _id: 1, at: "2026-12-20T13:30:15.5Z", taken: true }, { _id: 2 }]);
    const added = { stock: [newRow(stockFields[0]!)] };
    expect(evaluateForm(before, collectData(stockFields, added)).errors).toEqual([]);
  });

  test("a changed form keeps the rows only while they belong to its prefilled ones", () => {
    const values = entered();
    expect(carryOver(stockFields, stockFields, values, prefill(before).values)).toEqual(values);
    const preset = prefill(stock([{ _id: 7 }])).values;
    expect(carryOver(stockFields, stockFields, values, preset)).toEqual(initialValues(stockFields, preset));
  });
});

describe("local date and time", () => {
  test("keep the moment when converted back and forth", () => {
    const iso = fromLocalDateTime("2026-07-01T08:05");
    expect(iso).toMatch(/^2026-07-01T08:05[+-]\d{2}:\d{2}$/);
    expect(new Date(iso).getTime()).toBe(new Date("2026-07-01T08:05").getTime());
    expect(toLocalDateTime(iso)).toBe("2026-07-01T08:05");
  });

  test("leave unusable values alone", () => {
    expect(toLocalDateTime("soon")).toBe("");
    expect(toLocalDateTime(undefined)).toBe("");
    expect(fromLocalDateTime("soon")).toBe("soon");
  });
});

describe("tables", () => {
  const tableForm = normalizeForm({
    type: "object",
    properties: {
      rows: {
        type: "array",
        items: {
          type: "object",
          required: ["amount"],
          properties: {
            amount: { type: "number" },
            side: {
              anyOf: [
                { const: 1, title: "Debit" },
                { const: 2, title: "Credit" },
              ],
              default: 1,
            },
            checked: { type: "boolean" },
          },
        },
      },
    },
  })!;
  const tableFields = formFields(tableForm);

  test("rows start from the prefilled values, cell by cell", () => {
    const values = initialValues(tableFields, { rows: [{ amount: 3.5, side: 2 }] });
    expect(values).toEqual({ rows: [{ amount: 3.5, side: "2", checked: false }] });
  });

  test("a new row has the column defaults", () => {
    expect(newRow(tableFields[0]!)).toEqual({ amount: "", side: "1", checked: false });
  });

  test("rows are collected cell by cell and keep their position", () => {
    const values = {
      rows: [
        { amount: "", side: "", checked: false },
        { amount: "12", side: "2", checked: true },
      ],
    };
    const data = collectData(tableFields, values);
    expect(data).toEqual({ rows: [{ checked: false }, { amount: 12, side: 2, checked: true }] });
    expect(evaluateForm(tableForm, data).errors).toEqual([{ path: "/rows/0/amount", code: "required" }]);
  });
});
