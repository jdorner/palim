import { describe, expect, test } from "bun:test";
import type { OutputSchemaContext } from "@ext/types";
import { walkSchemaPath } from "@shared/workflows";
import { type TSchema, Type } from "@sinclair/typebox";
import * as fc from "fast-check";
import { compileOutputSchema } from "./outputSchemaCompiler";
import type { DagWorkflowDefinition, OutputSchemaShorthand } from "./schemas";
import { buildOutputSchemas } from "./workflowAnalysis";

// ---------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------

/** Recognized leaf type hints the compiler maps to `{ type: <t> }`. */
const RECOGNIZED_HINTS = ["string", "number", "boolean"] as const;

/** Property keys: non-empty identifier-like strings so keys are stable and distinct. */
const propertyKeyArb = fc.stringMatching(/^[a-z][a-zA-Z0-9_]{0,7}$/).filter((s) => s.length >= 1);

/** Step slug keys matching the DAG slug pattern (`^[a-z][a-z0-9-]*$`). */
const slugArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,9}$/).filter((s) => s.length >= 1);

/** A recognized leaf type-hint string. */
const recognizedLeafArb = fc.constantFrom(...RECOGNIZED_HINTS);

/**
 * Builds a shorthand arbitrary containing only recognized leaves and nested maps.
 * Kept shallow so generated fixtures stay focused and fast.
 */
const recognizedShorthandArb: fc.Arbitrary<OutputSchemaShorthand> = fc.letrec<{
  node: string | OutputSchemaShorthand;
  map: OutputSchemaShorthand;
}>((tie) => ({
  node: fc.oneof({ maxDepth: 2, depthSize: "small" }, recognizedLeafArb, tie("map")),
  map: fc.dictionary(propertyKeyArb, tie("node"), { minKeys: 0, maxKeys: 3 }),
})).map;

/** Trigger types accepted by the DAG trigger schema. */
const triggerTypeArb = fc.constantFrom("webhook", "schedule", "manual", "filewatcher");

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** Type guard for a plain object node (used while walking emitted schemas). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds a minimal `DagWorkflowDefinition`-shaped fixture. `buildOutputSchemas`
 * only reads `definition.steps` (each entry's `.type` and `.outputSchema`) and
 * `definition.trigger.type`/`.outputSchema`, so a focused object literal cast to
 * the definition type is sufficient and realistic.
 *
 * @param steps - Map of slug to a minimal step definition (`type` + optional shorthand)
 * @param trigger - Trigger type plus optional shorthand
 * @returns A definition object cast to `DagWorkflowDefinition`
 */
function makeDefinition(
  steps: Record<string, { type: string; outputSchema?: OutputSchemaShorthand }>,
  trigger: { type: string; outputSchema?: OutputSchemaShorthand } = { type: "manual" },
): DagWorkflowDefinition {
  return {
    name: "fixture-workflow",
    trigger,
    steps,
    edges: [],
  } as unknown as DagWorkflowDefinition;
}

/**
 * A resolver that never returns a handler schema (handler-absent scenarios).
 *
 * @returns `undefined` for every step type
 */
function noHandler(): TSchema | undefined {
  return undefined;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("buildOutputSchemas", () => {
  describe("extension trigger types", () => {
    const registered = Type.Object({ updates: Type.Array(Type.Object({ name: Type.String() })) });
    const withTrigger = (trigger: DagWorkflowDefinition["trigger"]): DagWorkflowDefinition => ({
      ...makeDefinition({}),
      trigger,
    });

    test("the registered payload schema describes trigger.payload", () => {
      const { outputSchemas } = buildOutputSchemas(
        withTrigger({ type: "extension-update" }),
        () => undefined,
        (type) => (type === "extension-update" ? registered : undefined),
      );
      expect(outputSchemas.trigger).toEqual(JSON.parse(JSON.stringify(registered)));
    });

    test("a workflow's own outputSchema wins over the registered one", () => {
      const { outputSchemas } = buildOutputSchemas(
        withTrigger({ type: "extension-update", outputSchema: { count: "number" } }),
        () => undefined,
        () => registered,
      );
      expect(outputSchemas.trigger).toEqual(compileOutputSchema({ count: "number" }));
      expect(outputSchemas.builtin?.trigger).toEqual(JSON.parse(JSON.stringify(registered)));
    });

    test("an unregistered type has no trigger schema", () => {
      const { outputSchemas } = buildOutputSchemas(
        withTrigger({ type: "gone-away" }),
        () => undefined,
        () => undefined,
      );
      expect(outputSchemas.trigger).toBeNull();
    });
  });

  describe("built-in schemas", () => {
    test("carry the type's schemas whether or not a shorthand overrides them", () => {
      const handler = Type.Object({ text: Type.String() });
      const { outputSchemas } = buildOutputSchemas(
        makeDefinition(
          {
            custom: { type: "ext-step", outputSchema: { other: "number" } },
            plain: { type: "ext-step" },
            agent: { type: "agent" },
          },
          { type: "filewatcher", outputSchema: { updates: ["string"] } },
        ),
        (type) => (type === "ext-step" ? handler : undefined),
      );
      const handlerJson = JSON.parse(JSON.stringify(handler));
      expect(outputSchemas.trigger).toEqual(compileOutputSchema({ updates: ["string"] }));
      expect(outputSchemas.builtin?.trigger).toEqual(
        compileOutputSchema({ source: "string", id: "string", slug: "string", filename: "string", event: "string" }),
      );
      expect(outputSchemas.steps.custom).toEqual(compileOutputSchema({ other: "number" }));
      expect(outputSchemas.builtin?.steps).toEqual({ custom: handlerJson, plain: handlerJson });
    });

    test("a portal trigger's built-in schema includes its form fields", () => {
      const fields = { type: "object", properties: { note: { type: "string" } } };
      const definition = {
        ...makeDefinition({}),
        trigger: { type: "portal", portal: { form: { version: 1, schema: fields } }, outputSchema: { x: "string" } },
      } as unknown as DagWorkflowDefinition;
      const { outputSchemas } = buildOutputSchemas(definition, noHandler);
      const builtinProps = outputSchemas.builtin?.trigger?.properties as Record<string, unknown>;
      expect(builtinProps.data).toEqual(fields);
      expect(builtinProps.file).toBeUndefined();
      expect(outputSchemas.trigger).toEqual(compileOutputSchema({ x: "string" }));
    });

    test("a portal trigger with a form describes its files within the data", () => {
      const form = {
        version: 1,
        schema: { type: "object", properties: { scans: { type: "array", items: { type: "object", format: "file" } } } },
      };
      const definition = {
        ...makeDefinition({}),
        trigger: { type: "portal", portal: { form } },
      } as unknown as DagWorkflowDefinition;
      const { trigger } = buildOutputSchemas(definition, noHandler).outputSchemas;
      expect(walkSchemaPath(trigger, ["data", "scans", "0", "path"]).resolved).toBe(true);
      expect(walkSchemaPath(trigger, ["data", "scans", "0", "nope"]).resolved).toBe(false);
      expect(walkSchemaPath(trigger, ["file"]).resolved).toBe(false);
    });
  });

  describe("source precedence", () => {
    test("Output-schema source precedence", () => {
      fc.assert(
        fc.property(
          slugArb,
          propertyKeyArb,
          recognizedShorthandArb,
          propertyKeyArb,
          fc.boolean(),
          fc.boolean(),
          (slug, stepType, handAuthored, handlerKey, hasHandAuthored, hasHandler) => {
            // A handler TypeBox schema distinct from the hand-authored shorthand.
            const handlerSchema = Type.Object({ [handlerKey]: Type.String() });
            const serializedHandler = JSON.parse(JSON.stringify(handlerSchema)) as Record<string, unknown>;
            const compiledHandAuthored = compileOutputSchema(handAuthored);

            const stepDef: { type: string; outputSchema?: OutputSchemaShorthand } = { type: stepType };
            if (hasHandAuthored) {
              stepDef.outputSchema = handAuthored;
            }

            const definition = makeDefinition({ [slug]: stepDef });
            const resolver = (type: string): TSchema | undefined =>
              hasHandler && type === stepType ? handlerSchema : undefined;

            const { outputSchemas } = buildOutputSchemas(definition, resolver);
            const emitted = outputSchemas.steps[slug];

            if (hasHandAuthored) {
              // Combinations 1 & 2: hand-authored wins (over handler and over absence).
              expect(emitted).toEqual(compiledHandAuthored);
              // Explicitly NOT the handler schema (when a handler was present).
              if (hasHandler) {
                expect(emitted).not.toEqual(serializedHandler);
              }
            } else if (hasHandler) {
              // Combination 3: no hand-authored, handler present -> serialized handler.
              expect(emitted).toEqual(serializedHandler);
            } else {
              // Combination 4: neither -> slug absent.
              expect(slug in outputSchemas.steps).toBe(false);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe("canonical JSON Schema output", () => {
    test("Every emitted schema is canonical JSON Schema", () => {
      // A step arbitrary that may carry a hand-authored shorthand and a type that
      // may or may not resolve to a handler schema.
      const stepArb = fc.record({
        type: propertyKeyArb,
        outputSchema: fc.option(recognizedShorthandArb, { nil: undefined }),
      });

      fc.assert(
        fc.property(
          fc.dictionary(slugArb, stepArb, { minKeys: 0, maxKeys: 4 }),
          triggerTypeArb,
          fc.option(recognizedShorthandArb, { nil: undefined }),
          fc.boolean(),
          (steps, triggerType, triggerShorthand, provideHandlers) => {
            const definition = makeDefinition(steps, { type: triggerType, outputSchema: triggerShorthand });
            // When enabled, every step type resolves to a simple handler schema.
            const resolver = provideHandlers ? (): TSchema => Type.Object({ ok: Type.Boolean() }) : noHandler;

            const { outputSchemas } = buildOutputSchemas(definition, resolver);

            // Every emitted step value is a plain JSON Schema record (never a string).
            for (const value of Object.values(outputSchemas.steps)) {
              expect(typeof value).not.toBe("string");
              expect(isRecord(value)).toBe(true);
            }

            // A non-null trigger schema is likewise a plain JSON Schema record.
            if (outputSchemas.trigger !== null) {
              expect(typeof outputSchemas.trigger).not.toBe("string");
              expect(isRecord(outputSchemas.trigger)).toBe(true);
            }
          },
        ),
        { numRuns: 100 },
      );
    });
  });

  describe("non-fatal resolution", () => {
    test("New validation and compilation are non-fatal", () => {
      fc.assert(
        fc.property(fc.uniqueArray(slugArb, { minLength: 1, maxLength: 5 }), fc.integer(), (slugs, throwIndexSeed) => {
          // Pick one slug whose handler resolution will throw; every other slug
          // resolves normally to a valid handler schema.
          const throwIndex = ((throwIndexSeed % slugs.length) + slugs.length) % slugs.length;
          const throwingSlug = slugs[throwIndex]!;
          // Each slug gets a distinct type so the resolver can target one type.
          const stepEntries: Record<string, { type: string }> = {};
          for (const slug of slugs) {
            stepEntries[slug] = { type: `type-${slug}` };
          }

          const definition = makeDefinition(stepEntries);
          const throwingType = `type-${throwingSlug}`;
          const resolver = (type: string): TSchema | undefined => {
            if (type === throwingType) {
              throw new Error("resolver failure for this step type");
            }
            return Type.Object({ ok: Type.Boolean() });
          };

          let result: ReturnType<typeof buildOutputSchemas> | undefined;
          // The builder must never throw despite the resolver throwing.
          expect(() => {
            result = buildOutputSchemas(definition, resolver);
          }).not.toThrow();

          expect(result).not.toBeUndefined();
          const steps = result!.outputSchemas.steps;

          // The throwing step is skipped (absent from the emitted steps).
          expect(throwingSlug in steps).toBe(false);

          // Every other step still resolved and appears in the emitted steps.
          for (const slug of slugs) {
            if (slug !== throwingSlug) {
              expect(slug in steps).toBe(true);
            }
          }
        }),
        { numRuns: 100 },
      );
    });
  });

  describe("reference resolution", () => {
    /** Resolver: "ref" steps derive their schema from the reference in their `ref` field. */
    const resolver = (
      type: string,
      stepDef: Record<string, unknown>,
      ctx: OutputSchemaContext,
    ): TSchema | undefined => {
      if (type === "fetch") return Type.Object({ data: Type.Object({ id: Type.Number() }) });
      if (type === "ref") {
        const inherited = ctx.resolveReferenceSchema(stepDef.ref as string);
        return Type.Object({ value: inherited ?? Type.Unknown() });
      }
      return undefined;
    };

    test("resolves another step's result path regardless of declaration order", () => {
      const definition = makeDefinition({
        copy: { type: "ref", ref: "steps.fetch.result.data" },
        fetch: { type: "fetch" },
      } as unknown as Record<string, { type: string }>);
      const { outputSchemas } = buildOutputSchemas(definition, resolver);
      expect(outputSchemas.steps.copy).toEqual({
        type: "object",
        properties: { value: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
        required: ["value"],
      });
    });

    test("resolves trigger payload paths", () => {
      const definition = makeDefinition(
        { copy: { type: "ref", ref: "trigger.payload.user" } } as unknown as Record<string, { type: string }>,
        { type: "manual", outputSchema: { user: { name: "string" } } },
      );
      const { outputSchemas } = buildOutputSchemas(definition, resolver);
      const value = (outputSchemas.steps.copy as { properties: Record<string, unknown> }).properties.value;
      expect(value).toEqual(
        outputSchemas.trigger?.properties && (outputSchemas.trigger.properties as Record<string, unknown>).user,
      );
    });

    test("self-references, cycles, and unknown references resolve to no schema without throwing", () => {
      const definition = makeDefinition({
        self: { type: "ref", ref: "steps.self.result.value" },
        a: { type: "ref", ref: "steps.b.result.value" },
        b: { type: "ref", ref: "steps.a.result.value" },
        unknown: { type: "ref", ref: "steps.missing.result" },
        bad: { type: "ref", ref: "env.HOME" },
      } as unknown as Record<string, { type: string }>);
      const { outputSchemas } = buildOutputSchemas(definition, resolver);
      const schemaValue = (slug: string) =>
        (outputSchemas.steps[slug] as { properties: Record<string, unknown> }).properties.value;
      expect(schemaValue("self")).toEqual({});
      expect(schemaValue("unknown")).toEqual({});
      expect(schemaValue("bad")).toEqual({});
      // In a cycle, the inner lookup sees the in-progress step as having no
      // schema, so both sides settle on the unconstrained fallback.
      expect(schemaValue("a")).toEqual({});
      expect(schemaValue("b")).toEqual({});
    });
  });

  describe("aggregator", () => {
    test("emits the counts and per-iteration results keyed by every body step", () => {
      const definition = {
        name: "fixture-workflow",
        trigger: { type: "manual" },
        steps: {
          each: { type: "iterator", items: "{{trigger.payload.items}}" },
          fetch: { type: "fetch" },
          store: { type: "store" },
          done: { type: "aggregator", iterator: "each" },
        },
        edges: [
          { from: "each", to: "fetch", branch: "each" },
          { from: "fetch", to: "store" },
          { from: "store", to: "done" },
        ],
      } as unknown as DagWorkflowDefinition;
      const resolver = (type: string): TSchema | undefined =>
        type === "store" ? Type.Object({ id: Type.String() }) : undefined;

      const { outputSchemas } = buildOutputSchemas(definition, resolver);
      const props = (outputSchemas.steps.done as { properties: Record<string, unknown> }).properties;
      expect(props.totalItems).toEqual({ type: "number" });
      expect(props.succeeded).toEqual({ type: "number" });
      expect(props.failed).toEqual({ type: "number" });
      expect(props.results).toEqual({
        type: "array",
        items: { type: "object", properties: { fetch: {}, store: outputSchemas.steps.store } },
      });
    });

    test("a hand-authored outputSchema still wins over the built-in schema", () => {
      const definition = makeDefinition({
        each: { type: "iterator" },
        done: { type: "aggregator", outputSchema: { count: "number" } },
      });
      const { outputSchemas } = buildOutputSchemas(definition, noHandler);
      expect(outputSchemas.steps.done).toEqual(compileOutputSchema({ count: "number" }));
    });
  });
});
