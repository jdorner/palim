import { describe, expect, test } from "bun:test";
import { evaluateForm, formFields, normalizeForm } from "../../../../shared/forms";
import { carryOver, collectData, fromLocalDateTime, initialValues, toLocalDateTime } from "./values";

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

describe("initialValues and collectData", () => {
  test("use defaults, parse numbers, and omit empty fields", () => {
    const values = initialValues(fields);
    expect(values).toMatchObject({ costCenter: "", count: 2, urgent: false, size: "", at: "", tags: ["a"] });

    values.amount = "12.5";
    values.size = "2";
    expect(collectData(fields, values)).toEqual({ amount: 12.5, count: 2, urgent: false, size: 2, tags: ["a"] });
  });

  test("the collected data passes the shared check", () => {
    const values = { ...initialValues(fields), costCenter: "CC-7", amount: 3, at: "2026-12-20T14:30" };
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

describe("carryOver", () => {
  test("keeps inputs of fields that still exist with the same type", () => {
    const after = formFields(
      normalizeForm({
        type: "object",
        properties: {
          costCenter: { type: "string" },
          count: { type: "string" },
          extra: { type: "number", default: 1 },
        },
      }),
    );
    const values = { ...initialValues(fields), costCenter: "CC-7", count: 5 };
    expect(carryOver(fields, after, values)).toEqual({ costCenter: "CC-7", count: "", extra: 1 });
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
