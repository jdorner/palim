import { describe, expect, expectTypeOf, test } from "bun:test";
import type { SecretSchemaEntry as SharedSecretSchemaEntry } from "@shared/extensions";
import { Value } from "@sinclair/typebox/value";
import { ExtensionManifestSchema, type SecretSchemaEntry } from "./types";

describe("SecretSchemaEntry", () => {
  test("the shared interface matches the TypeBox manifest schema", () => {
    // Compile-time check (enforced by `bunx tsc --noEmit`): the shared interface
    // used by the frontend and the vault must not drift from the schema that
    // validates extension manifests.
    expectTypeOf<SecretSchemaEntry>().toEqualTypeOf<SharedSecretSchemaEntry>();
  });
});

describe("ExtensionManifestSchema - deprecated", () => {
  test("accepts a notice, a blank one, and none", () => {
    for (const deprecated of ["Use error-workflow instead.", "", undefined]) {
      expect(Value.Check(ExtensionManifestSchema, { name: "old-ext", version: "1.0.0", deprecated })).toBe(true);
    }
  });

  test("rejects a notice that is not a string", () => {
    expect(Value.Check(ExtensionManifestSchema, { name: "old-ext", version: "1.0.0", deprecated: true })).toBe(false);
  });
});
