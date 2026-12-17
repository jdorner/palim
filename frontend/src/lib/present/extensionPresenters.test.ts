import { describe, expect, test } from "bun:test";
import type { Component } from "svelte";
import type { ExtensionInfo, ExtensionUiPresenter } from "$shared/extensions";
import type { PresentEntry } from "$shared/present";
import { extensionCardHref, extensionPresenterEntries, syncExtensionPresenters } from "./extensionPresenters";
import { getPresenter } from "./presenters";

const TableIcon = (() => {}) as unknown as Component;
const resolveIcon = (name: string) => (name === "TableIcon" ? TableIcon : null);

const entry = (type: string, ref: string): PresentEntry => ({ v: 1, type, ref, summary: "s" });

function ext(name: string, presenters: ExtensionUiPresenter[], enabled = true): ExtensionInfo {
  return { name, version: "1.0.0", enabled, ui: { navigation: [], presenters } } as unknown as ExtensionInfo;
}

const TABLE: ExtensionUiPresenter = {
  type: "datatables:table",
  icon: "TableIcon",
  link: { page: "tables", path: "t/{ref}" },
  module: "/ext-ui/datatables/h1/card.table-a.js",
  css: "/ext-ui/datatables/h1/styles.css",
};

describe("extensionCardHref", () => {
  test("puts the encoded ref into the page's sub-path", () => {
    expect(extensionCardHref("datatables", { page: "tables", path: "t/{ref}" }, { ref: "a b/c" })).toBe(
      "#/ext-page/datatables/tables/t/a%20b%2Fc",
    );
  });

  test("links the page itself without a path", () => {
    expect(extensionCardHref("mail", { page: "accounts" }, { ref: "x" })).toBe("#/ext-page/mail/accounts");
  });

  test("carries the declared data fields as query parameters, strings as they are and the rest as JSON", () => {
    const href = extensionCardHref(
      "datatables",
      { page: "tables", path: "t/{ref}", query: ["filters", "sort", "label", "missing"] },
      { ref: "items", data: { filters: [{ column: "active", op: "eq", value: true }], label: "a&b", other: 1 } },
    );
    const [path, query] = href.split("?");
    expect(path).toBe("#/ext-page/datatables/tables/t/items");
    const params = new URLSearchParams(query);
    expect([...params.keys()]).toEqual(["filters", "label"]);
    expect(JSON.parse(params.get("filters")!)).toEqual([{ column: "active", op: "eq", value: true }]);
    expect(params.get("label")).toBe("a&b");
  });

  test("adds no query when the entry has none of the declared fields", () => {
    expect(extensionCardHref("datatables", { page: "tables", path: "t/{ref}", query: ["filters"] }, { ref: "x" })).toBe(
      "#/ext-page/datatables/tables/t/x",
    );
  });
});

describe("extensionPresenterEntries", () => {
  test("lists built renderers of enabled extensions with module, icon and link", () => {
    const [item, ...rest] = extensionPresenterEntries([ext("datatables", [TABLE])], resolveIcon);
    expect(rest).toEqual([]);
    expect(item?.type).toBe("datatables:table");
    expect(item?.presenter.extension).toEqual({
      extension: { name: "datatables", version: "1.0.0" },
      module: TABLE.module!,
      css: TABLE.css,
    });
    expect(item?.presenter.icon).toBe(TableIcon as never);
    expect(item?.presenter.href?.(entry("datatables:table", "leads"))).toBe("#/ext-page/datatables/tables/t/leads");
  });

  test("leaves out disabled extensions and failed builds", () => {
    const failed: ExtensionUiPresenter = { type: "mail:account", error: "boom" };
    expect(extensionPresenterEntries([ext("datatables", [TABLE], false), ext("mail", [failed])], resolveIcon)).toEqual(
      [],
    );
  });

  test("an unknown icon and a missing link leave the defaults", () => {
    const plain: ExtensionUiPresenter = { type: "mail:account", icon: "NopeIcon", module: "/m.js" };
    const [item] = extensionPresenterEntries([ext("mail", [plain])], resolveIcon);
    expect(item?.presenter.icon).toBeUndefined();
    expect(item?.presenter.href).toBeUndefined();
  });
});

describe("syncExtensionPresenters", () => {
  test("registers, keeps, replaces on rebuild, and removes renderers as the list changes", () => {
    let push: (list: ExtensionInfo[]) => void = () => {};
    const stop = syncExtensionPresenters((callback) => {
      push = callback;
      callback([ext("datatables", [TABLE])]);
      return () => {};
    }, resolveIcon);

    const first = getPresenter("datatables:table");
    expect(first?.extension?.module).toBe(TABLE.module!);

    // A refetch with the same declaration keeps the registered renderer (no remount).
    push([ext("datatables", [{ ...TABLE }])]);
    expect(getPresenter("datatables:table")).toBe(first);

    // A rebuild (new module URL) replaces it.
    push([ext("datatables", [{ ...TABLE, module: "/ext-ui/datatables/h2/card.table-b.js" }])]);
    expect(getPresenter("datatables:table")?.extension?.module).toBe("/ext-ui/datatables/h2/card.table-b.js");

    // Disabling the extension removes it.
    push([ext("datatables", [TABLE], false)]);
    expect(getPresenter("datatables:table")).toBeUndefined();

    push([ext("datatables", [TABLE])]);
    stop();
    expect(getPresenter("datatables:table")).toBeUndefined();
  });
});
