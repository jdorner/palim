import { describe, expect, test } from "bun:test";
import { jsonSchemaToShorthand, shorthandConflicts } from "./schemaShorthand";

describe("jsonSchemaToShorthand", () => {
  test("converts leaves, nested objects, arrays, and open objects", () => {
    expect(
      jsonSchemaToShorthand({
        type: "object",
        properties: {
          name: { type: "string" },
          count: { type: "integer" },
          ok: { type: "boolean" },
          tags: { type: "array", items: { type: "string" } },
          meta: { type: "object", additionalProperties: true },
          file: { type: "object", properties: { size: { type: "number" } } },
          anything: {},
        },
      }),
    ).toEqual({
      name: "string",
      count: "number",
      ok: "boolean",
      tags: ["string"],
      meta: "object",
      file: { size: "number" },
      anything: "any",
    });
  });

  test("maps nullable types and literal unions to the non-null type", () => {
    expect(
      jsonSchemaToShorthand({
        type: "object",
        properties: {
          a: { type: ["string", "null"] },
          b: { anyOf: [{ type: "number" }, { type: "null" }] },
          c: { anyOf: [{ const: "x" }, { const: "y" }] },
          d: { anyOf: [{ type: "string" }, { type: "number" }] },
          e: { enum: ["one", "two"] },
        },
      }),
    ).toEqual({ a: "string", b: "number", c: "string", d: "any", e: "string" });
  });

  test("returns undefined for schemas that are not objects with properties", () => {
    expect(jsonSchemaToShorthand(null)).toBeUndefined();
    expect(jsonSchemaToShorthand({ type: "string" })).toBeUndefined();
    expect(jsonSchemaToShorthand({ type: "object" })).toBeUndefined();
  });
});

describe("shorthandConflicts", () => {
  test("reports unknown fields and type mismatches", () => {
    expect(
      shorthandConflicts(
        { updates: ["string"], id: "number", slug: "string", file: { path: "number" } },
        { id: "string", slug: "string", updates: [{ name: "string" }], file: { path: "string" } },
      ),
    ).toEqual(["updates[]", "id", "file.path"]);
    expect(shorthandConflicts({ extra: "string" }, { id: "string" })).toEqual(["extra"]);
  });

  test("treats any, open objects, and omitted fields as compatible", () => {
    expect(
      shorthandConflicts(
        { a: "any", data: { x: "string" }, b: "object" },
        { a: "number", data: "object", b: { y: "string" }, c: "string" },
      ),
    ).toEqual([]);
  });
});
