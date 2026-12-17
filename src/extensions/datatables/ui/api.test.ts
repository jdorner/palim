import { describe, expect, test } from "bun:test";
import { tableViewFromQuery, toTableView } from "./api";

describe("toTableView", () => {
  test("keeps well-formed filters and sort", () => {
    expect(
      toTableView(
        [
          { column: "aktiv", op: "eq", value: true },
          { column: "preis", op: "isNull" },
        ],
        {
          column: "preis",
          desc: true,
        },
      ),
    ).toEqual({
      filters: [
        { column: "aktiv", op: "eq", value: true },
        { column: "preis", op: "isNull" },
      ],
      sort: { column: "preis", desc: true },
    });
  });

  test("drops malformed filters and sorts", () => {
    expect(
      toTableView(
        [null, "x", { column: "", op: "eq" }, { column: "a", op: "like" }, { column: "b", op: "ne", value: 1 }],
        {
          column: 3,
        },
      ),
    ).toEqual({ filters: [{ column: "b", op: "ne", value: 1 }] });
    expect(toTableView({ column: "a" }, "preis")).toEqual({ filters: [] });
  });

  test("sorts ascending unless desc is true", () => {
    expect(toTableView(undefined, { column: "a", desc: "yes" }).sort).toEqual({ column: "a", desc: false });
  });
});

describe("tableViewFromQuery", () => {
  test("reads the JSON parameters a card link carries", () => {
    const query = new URLSearchParams({
      filters: JSON.stringify([{ column: "aktiv", op: "eq", value: true }]),
      sort: JSON.stringify({ column: "_id", desc: true }),
    });
    expect(tableViewFromQuery(query)).toEqual({
      filters: [{ column: "aktiv", op: "eq", value: true }],
      sort: { column: "_id", desc: true },
    });
  });

  test("opens the table unfiltered for a missing or broken query", () => {
    expect(tableViewFromQuery(new URLSearchParams())).toEqual({ filters: [] });
    expect(tableViewFromQuery(new URLSearchParams({ filters: "[oops", sort: "{" }))).toEqual({ filters: [] });
  });
});
