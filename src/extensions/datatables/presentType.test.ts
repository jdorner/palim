import { afterEach, describe, expect, test } from "bun:test";
import type { ExtensionContext } from "@ext/types";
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
