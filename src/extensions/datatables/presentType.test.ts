import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionContext } from "@ext/types";
import { Value } from "@sinclair/typebox/value";
import { getPresentType, type PresentTypeDefinition, registerPresentType } from "@src/present";
import { createTestDb } from "@src/test/db";
import { registerTablePresentType, summarizeTable } from "./presentType";
import { DataTableStore } from "./store";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A `ctx.present` that registers under `datatables:` like the real context. */
function fakeCtx(): Pick<ExtensionContext, "present"> {
  return {
    present: {
      register: (name: string, definition: PresentTypeDefinition) => {
        cleanups.push(registerPresentType(`datatables:${name}`, definition));
        return `datatables:${name}`;
      },
    },
  };
}

function storeWithTable(columns = 2, rows = 3): DataTableStore {
  const store = new DataTableStore(createTestDb() as never);
  store.createTable({
    name: "leads",
    label: "Leads",
    columns: Array.from({ length: columns }, (_, i) => ({ key: `c${i}`, label: `C${i}`, type: "text" as const })),
  });
  if (rows > 0)
    store.insertRows(
      "leads",
      Array.from({ length: rows }, (_, i) => ({ c0: `row ${i}` })),
    );
  return store;
}

describe("datatables:table card type", () => {
  test("registers under the extension's name", () => {
    expect(registerTablePresentType(fakeCtx(), storeWithTable())).toBe("datatables:table");
    expect(getPresentType("datatables:table")?.refHint).toBe("<table-name>");
  });

  test("accepts an existing table and refuses an unknown one with a hint", () => {
    registerTablePresentType(fakeCtx(), storeWithTable());
    const type = getPresentType("datatables:table")!;
    expect(type.validate?.("leads", undefined, { cwd: "/home/user/work" })).toBeUndefined();
    expect(type.validate?.("nope", undefined, { cwd: "/home/user/work" })).toContain("datatable list");
  });

  test("summarizes label, row count and columns", () => {
    expect(summarizeTable(storeWithTable(2, 3), "leads")).toBe('Data table "Leads" (leads): 3 rows; columns: c0, c1');
    expect(summarizeTable(storeWithTable(1, 1), "leads")).toBe('Data table "Leads" (leads): 1 row; columns: c0');
  });

  test("names at most eight columns in the summary", () => {
    expect(summarizeTable(storeWithTable(10, 0), "leads")).toBe(
      'Data table "Leads" (leads): 0 rows; columns: c0, c1, c2, c3, c4, c5, c6, c7, +2 more',
    );
  });
});

describe("datatables:table card views", () => {
  const cwd = { cwd: "/home/user/work" };
  const active = { filters: [{ column: "c0", op: "eq" as const, value: "row 1" }] };

  test("takes filters, sort and title as --data", () => {
    registerTablePresentType(fakeCtx(), storeWithTable());
    const schema = getPresentType("datatables:table")!.dataSchema!;
    expect(Value.Check(schema, { ...active, sort: { column: "c1", desc: true }, title: "Active" })).toBe(true);
    expect(Value.Check(schema, { filters: [{ column: "c0", op: "like" }] })).toBe(false);
    expect(Value.Check(schema, { rows: [] })).toBe(false);
  });

  test("accepts a view over existing columns", () => {
    registerTablePresentType(fakeCtx(), storeWithTable());
    const type = getPresentType("datatables:table")!;
    expect(type.validate?.("leads", { ...active, sort: { column: "_id", desc: true } }, cwd)).toBeUndefined();
  });

  test("refuses a view over an unknown column with a hint at the schema", () => {
    registerTablePresentType(fakeCtx(), storeWithTable());
    const type = getPresentType("datatables:table")!;
    const filtered = type.validate?.("leads", { filters: [{ column: "nope", op: "eq", value: 1 }] }, cwd);
    expect(filtered).toContain('Unknown column "nope"');
    expect(filtered).toContain("datatable schema leads");
    expect(type.validate?.("leads", { sort: { column: "nope" } }, cwd)).toContain('Unknown column "nope"');
  });

  test("summarizes the filter, the matching rows and the order", () => {
    const store = storeWithTable(2, 3);
    expect(summarizeTable(store, "leads", { ...active, sort: { column: "c1", desc: true } })).toBe(
      'Data table "Leads" (leads) where c0 eq row 1: 1 of 3 rows; sorted by c1 descending; columns: c0, c1',
    );
    expect(summarizeTable(store, "leads", { sort: { column: "c0" } })).toBe(
      'Data table "Leads" (leads): 3 rows; sorted by c0; columns: c0, c1',
    );
  });

  test("names the view's title and writes non-string values as JSON", () => {
    const store = storeWithTable(2, 3);
    expect(
      summarizeTable(store, "leads", {
        title: "Few",
        filters: [{ column: "c0", op: "in", value: ["row 0", "row 2"] }],
      }),
    ).toBe('"Few" from Data table "Leads" (leads) where c0 in ["row 0","row 2"]: 2 of 3 rows; columns: c0, c1');
  });
});
