import { describe, expect, test } from "bun:test";
import { parsePayloadText, payloadSkeleton, payloadSkeletonFromSchema } from "./payloadSkeleton";

describe("payloadSkeleton", () => {
  test("no schema gives an empty object", () => {
    expect(payloadSkeleton(undefined)).toEqual({});
    expect(payloadSkeleton({})).toEqual({});
  });

  test("each leaf type gets its placeholder", () => {
    expect(
      payloadSkeleton({ s: "string", n: "number", b: "boolean", o: "object", a: "any", x: "unknown-hint" }),
    ).toEqual({ s: "", n: 0, b: false, o: {}, a: null, x: null });
  });

  test("arrays become empty arrays and nested maps are recursed", () => {
    expect(
      payloadSkeleton({ tags: ["string"], items: [{ id: "string" }], task: { id: "string", meta: { n: "number" } } }),
    ).toEqual({
      tags: [],
      items: [],
      task: { id: "", meta: { n: 0 } },
    });
  });
});

describe("payloadSkeletonFromSchema", () => {
  test("no schema, or one that is no object, gives an empty object", () => {
    expect(payloadSkeletonFromSchema(undefined)).toEqual({});
    expect(payloadSkeletonFromSchema(null)).toEqual({});
    expect(payloadSkeletonFromSchema({ type: "string" })).toEqual({});
    expect(payloadSkeletonFromSchema({ type: "object", additionalProperties: true })).toEqual({});
  });

  test("matches the shorthand skeleton for compiled shorthand", () => {
    const schema = {
      type: "object",
      properties: {
        s: { type: "string" },
        n: { type: "number" },
        i: { type: "integer" },
        b: { type: "boolean" },
        o: { type: "object", additionalProperties: true },
        a: {},
        tags: { type: "array", items: { type: "string" } },
        task: { type: "object", properties: { id: { type: "string" } } },
      },
    };
    expect(payloadSkeletonFromSchema(schema)).toEqual({
      s: "",
      n: 0,
      i: 0,
      b: false,
      o: {},
      a: null,
      tags: [],
      task: { id: "" },
    });
  });
});

describe("parsePayloadText", () => {
  test("accepts any JSON value", () => {
    expect(parsePayloadText('{"month":"2026-10"}')).toEqual({ ok: true, value: { month: "2026-10" } });
    expect(parsePayloadText("[1]")).toEqual({ ok: true, value: [1] });
  });

  test("rejects invalid and empty text", () => {
    expect(parsePayloadText("{month: 1")).toEqual({ ok: false });
    expect(parsePayloadText("   ")).toEqual({ ok: false });
  });
});
