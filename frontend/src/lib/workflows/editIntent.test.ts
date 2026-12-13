import { beforeEach, describe, expect, test } from "bun:test";
import { requestEdit, takeEditRequest } from "./editIntent";

describe("edit request", () => {
  beforeEach(() => {
    takeEditRequest("");
  });

  test("is taken once by the requested workflow", () => {
    requestEdit("wf", { kind: "step", slug: "fetch" });
    expect(takeEditRequest("wf")).toEqual({ kind: "step", slug: "fetch" });
    expect(takeEditRequest("wf")).toBeNull();
  });

  test("selects the trigger", () => {
    requestEdit("wf", { kind: "trigger" });
    expect(takeEditRequest("wf")).toEqual({ kind: "trigger" });
  });

  test("is dropped by another workflow's page and does not fire later", () => {
    requestEdit("wf", { kind: "step", slug: "fetch" });
    expect(takeEditRequest("other")).toBeNull();
    expect(takeEditRequest("wf")).toBeNull();
  });

  test("a newer request replaces the earlier one", () => {
    requestEdit("a", { kind: "step", slug: "one" });
    requestEdit("b", { kind: "step", slug: "two" });
    expect(takeEditRequest("a")).toBeNull();
  });

  test("nothing pending yields null", () => {
    expect(takeEditRequest("wf")).toBeNull();
  });
});
