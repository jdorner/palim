import { afterEach, describe, expect, test } from "bun:test";
import {
  after,
  base64Decode,
  base64Encode,
  before,
  int,
  jsonEscape,
  nowIso,
  num,
  round,
  setClock,
  stripDataUri,
  TEMPLATE_FUNCTION_NAMES,
  TEMPLATE_FUNCTIONS,
  trim,
} from "@shared/templateFunctions";
import * as fc from "fast-check";
import { TEMPLATE_FUNCTION_META, TEMPLATE_FUNCTION_NAME_LIST } from "../../../../shared/templateFunctionMeta";

describe("stripDataUri", () => {
  describe("data URI prefixes", () => {
    test("strips a standard image data URI prefix", () => {
      expect(stripDataUri("data:image/jpeg;base64,ABC123")).toBe("ABC123");
    });

    test("strips a png prefix", () => {
      expect(stripDataUri("data:image/png;base64,iVBORw0K")).toBe("iVBORw0K");
    });

    test("strips a prefix with extra media parameters", () => {
      expect(stripDataUri("data:image/svg+xml;charset=utf-8;base64,PD94bWw=")).toBe("PD94bWw=");
    });
  });

  describe("passthrough", () => {
    test("returns raw base64 unchanged when no prefix present", () => {
      expect(stripDataUri("ABC123")).toBe("ABC123");
    });

    test("coerces non-string input", () => {
      expect(stripDataUri(12345)).toBe("12345");
    });

    test("empty for null/undefined", () => {
      expect(stripDataUri(null)).toBe("");
      expect(stripDataUri(undefined)).toBe("");
    });
  });
});

describe("base64Decode", () => {
  test("decodes base64 to utf-8 text", () => {
    expect(base64Decode("aGVsbG8=")).toBe("hello");
  });

  test("round-trips with stripDataUri output", () => {
    const encoded = Buffer.from("world").toString("base64");
    expect(base64Decode(stripDataUri(`data:text/plain;base64,${encoded}`))).toBe("world");
  });
});

describe("base64Encode", () => {
  test("encodes utf-8 text to base64", () => {
    expect(base64Encode("hello")).toBe("aGVsbG8=");
  });

  test("coerces non-string input", () => {
    expect(base64Encode(12345)).toBe(Buffer.from("12345", "utf-8").toString("base64"));
  });

  test("empty for null/undefined", () => {
    expect(base64Encode(null)).toBe("");
    expect(base64Encode(undefined)).toBe("");
  });

  test("round-trips with base64Decode", () => {
    expect(base64Decode(base64Encode("user:pass"))).toBe("user:pass");
  });
});

describe("jsonEscape", () => {
  test("escapes double quotes", () => {
    expect(jsonEscape('he said "hi"')).toBe('he said \\"hi\\"');
  });

  test("escapes newlines and backslashes", () => {
    expect(jsonEscape("line1\nline2\\end")).toBe("line1\\nline2\\\\end");
  });

  test("produces a value that yields valid JSON when embedded between quotes", () => {
    const raw = 'quote " and newline \n and tab \t';
    const body = `{"data": "${jsonEscape(raw)}"}`;
    const parsed = JSON.parse(body) as { data: string };
    expect(parsed.data).toBe(raw);
  });
});

describe("after", () => {
  test("returns substring after the delimiter", () => {
    expect(after("data:image/jpeg;base64,XYZ", ",")).toBe("XYZ");
  });

  test("returns empty string when delimiter absent", () => {
    expect(after("nodelimiter", ",")).toBe("");
  });
});

describe("before", () => {
  test("returns substring before the delimiter", () => {
    expect(before("key=value", "=")).toBe("key");
  });

  test("returns whole string when delimiter absent", () => {
    expect(before("nodelimiter", "=")).toBe("nodelimiter");
  });
});

describe("trim", () => {
  test("trims surrounding whitespace", () => {
    expect(trim("  padded  ")).toBe("padded");
  });
});

describe("nowIso", () => {
  afterEach(() => {
    setClock(null);
  });

  test("returns a fixed ISO timestamp when the clock is injected", () => {
    setClock(() => Date.parse("2026-08-29T12:00:00.000Z"));
    expect(nowIso()).toBe("2026-08-29T12:00:00.000Z");
  });

  test("is deterministic across calls with a fixed clock", () => {
    setClock(() => 0);
    expect(nowIso()).toBe(nowIso());
    expect(nowIso()).toBe("1970-01-01T00:00:00.000Z");
  });
});

describe("base64 without Buffer", () => {
  test("gives the same results as Buffer", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 40 }), (text) => {
        const encoded = Buffer.from(text, "utf-8").toString("base64");
        expect(base64Encode(text)).toBe(encoded);
        expect(base64Decode(encoded)).toBe(Buffer.from(encoded, "base64").toString("utf-8"));
      }),
    );
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), fc.constantFrom("base64", "base64url"), (bytes, encoding) => {
        const encoded = Buffer.from(bytes).toString(encoding);
        expect(base64Decode(encoded)).toBe(Buffer.from(bytes).toString("utf-8"));
      }),
    );
  });

  test("ignores line breaks and a truncated end", () => {
    expect(base64Decode("SGVs\nbG8=")).toBe("Hello");
    expect(base64Decode("SGVsbG8")).toBe("Hello");
    expect(base64Decode("SGVsb")).toBe("Hel");
  });
});

describe("TEMPLATE_FUNCTION_NAMES", () => {
  test("contains the registered built-ins", () => {
    expect(TEMPLATE_FUNCTION_NAMES.has("stripDataUri")).toBe(true);
    expect(TEMPLATE_FUNCTION_NAMES.has("jsonEscape")).toBe(true);
    expect(TEMPLATE_FUNCTION_NAMES.has("base64Decode")).toBe(true);
    expect(TEMPLATE_FUNCTION_NAMES.has("notAFunction")).toBe(false);
  });

  test("is derived from the shared metadata name list", () => {
    expect([...TEMPLATE_FUNCTION_NAMES].sort()).toEqual([...TEMPLATE_FUNCTION_NAME_LIST].sort());
  });
});

describe("shared metadata / runtime registry consistency", () => {
  test("every implemented function has a metadata entry (no orphan implementations)", () => {
    const declared = new Set(TEMPLATE_FUNCTION_META.map((meta) => meta.name));
    for (const name of Object.keys(TEMPLATE_FUNCTIONS)) {
      expect(declared.has(name)).toBe(true);
    }
  });

  test("every metadata entry has an implementation (no orphan metadata)", () => {
    for (const meta of TEMPLATE_FUNCTION_META) {
      expect(typeof TEMPLATE_FUNCTIONS[meta.name]).toBe("function");
    }
  });

  test("metadata and implementation describe the same set of names", () => {
    expect(TEMPLATE_FUNCTION_META.map((meta) => meta.name).sort()).toEqual(Object.keys(TEMPLATE_FUNCTIONS).sort());
  });

  test("each metadata entry declares a signature, description, and return type", () => {
    for (const meta of TEMPLATE_FUNCTION_META) {
      expect(meta.signature.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(meta.returnType.length).toBeGreaterThan(0);
    }
  });
});

describe("num", () => {
  test("converts numeric strings, numbers, and booleans", () => {
    expect(num("42")).toBe(42);
    expect(num(" 1.5 ")).toBe(1.5);
    expect(num(7)).toBe(7);
    expect(num(true)).toBe(1);
  });

  test("yields NaN for empty or non-numeric values", () => {
    expect(num("")).toBeNaN();
    expect(num(null)).toBeNaN();
    expect(num("abc")).toBeNaN();
  });
});

describe("int", () => {
  test("truncates toward zero", () => {
    expect(int("3.9")).toBe(3);
    expect(int(-3.9)).toBe(-3);
  });
});

describe("round", () => {
  test("rounds numbers that print with an exponent", () => {
    expect(round(0.1 + 0.2 - 0.3, 2)).toBe(0);
    expect(round(1.5e-7, 7)).toBe(2e-7);
    expect(round(1e21)).toBe(1e21);
    expect(round(-1.26e21, -20)).toBe(-1.3e21);
  });

  test("accepts digit counts beyond the number range", () => {
    expect(round(1.5, 1e21)).toBe(1.5);
    expect(round(1e308, 5)).toBe(1e308);
    expect(round(1.5, -1e21)).toBe(0);
  });

  test("returns numbers without digits at the requested place unchanged", () => {
    expect(round(9.750439211803536e116, 5)).toBe(9.750439211803536e116);
    expect(round(2 ** 53, 2)).toBe(2 ** 53);
  });

  test("property: a finite number stays finite and moves by at most half a unit", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), fc.integer({ min: 0, max: 10 }), (n, digits) => {
        const result = round(n, digits);
        expect(Number.isFinite(result)).toBe(true);
        const tolerance = 0.5 * 10 ** -digits + Math.abs(n) * Number.EPSILON;
        expect(Math.abs(result - n)).toBeLessThanOrEqual(tolerance * (1 + 1e-9));
      }),
    );
  });

  test("property: rounding twice changes nothing", () => {
    fc.assert(
      fc.property(fc.double({ noNaN: true, noDefaultInfinity: true }), fc.integer({ min: 0, max: 10 }), (n, digits) => {
        const once = round(n, digits);
        expect(round(once, digits)).toBe(once);
      }),
    );
  });
});
