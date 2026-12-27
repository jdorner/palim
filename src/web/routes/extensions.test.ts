/**
 * Integration tests for the extension settings route's dynamic item enrichment.
 *
 * Uses the real getDb() (backed by the test DATA_DIR) and a mock registry
 * that provides controlled settingsSchema values.
 */

import { beforeEach, describe, expect, test } from "bun:test";
import type { ExtensionInfo } from "@shared/extensions";
import { Type } from "@sinclair/typebox";
import { getDb, schema } from "@src/db";
import type { ExtensionRegistry } from "@src/extensions";
import { clearDynamicProviders, registerDynamicItemProvider } from "@src/web/dynamicProviders";
import { eq } from "drizzle-orm";
import { Elysia } from "elysia";
import { extensionRoutes } from "./extensions";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Creates a minimal mock registry that returns a single extension with the
 * given settings schema, name and state.
 */
function createMockRegistry(
  settingsSchema: Record<string, unknown> | null,
  { name = "test-ext", enabled = true } = {},
): ExtensionRegistry {
  return {
    getEventBus: () => ({ dispatch: () => {} }),
    getLoadedExtensionInfo: (): ExtensionInfo[] => [
      {
        name,
        version: "1.0.0",
        description: "A test extension",
        deprecated: null,
        enabled,
        source: "builtin",
        core: false,
        toolCount: 0,
        routeCount: 0,
        queueCount: 0,
        skillCount: 0,
        settingsSchema,
        secretsSchema: null,
        error: null,
        warnings: [],
        ui: null,
      },
    ],
  } as unknown as ExtensionRegistry;
}

function createApp(settingsSchema: Record<string, unknown> | null) {
  const registry = createMockRegistry(settingsSchema);
  const app = new Elysia().use(extensionRoutes(() => registry));
  return app;
}

type TestApp = { handle: (req: Request) => Response | Promise<Response> };

function get(app: TestApp, path: string) {
  return app.handle(new Request(`http://localhost${path}`));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("extensionRoutes - dynamic item enrichment", () => {
  beforeEach(() => {
    clearDynamicProviders();
  });

  test("enriches availableItems from a registered dynamic provider", async () => {
    registerDynamicItemProvider("all-queue-names", () => ["agents", "chat", "converter", "scheduler", "workflows"]);

    const schema = {
      type: "object",
      properties: {
        monitoredQueues: {
          type: "array",
          items: { type: "string" },
          title: "Monitored Queues",
          availableItems: ["agents", "chat", "workflows"],
          dynamicItems: "all-queue-names",
          default: ["agents", "workflows"],
        },
      },
      required: [],
    };

    const app = createApp(schema);
    const res = await get(app, "/api/extensions/test-ext/settings");
    expect(res.status).toBe(200);

    const body = (await res.json()) as { schema: Record<string, any>; values: Record<string, unknown> };
    const prop = body.schema.properties.monitoredQueues;
    expect(prop.availableItems).toEqual(["agents", "chat", "converter", "scheduler", "workflows"]);
    // dynamicItems annotation is still present in the schema
    expect(prop.dynamicItems).toBe("all-queue-names");
  });

  test("preserves static availableItems when no provider is registered", async () => {
    const schema = {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "string" },
          availableItems: ["static1", "static2"],
          dynamicItems: "nonexistent-provider",
          default: [],
        },
      },
      required: [],
    };

    const app = createApp(schema);
    const res = await get(app, "/api/extensions/test-ext/settings");
    expect(res.status).toBe(200);

    const body = (await res.json()) as { schema: Record<string, any>; values: Record<string, unknown> };
    expect(body.schema.properties.items.availableItems).toEqual(["static1", "static2"]);
  });

  test("returns schema unchanged when no dynamicItems are declared", async () => {
    const schema = {
      type: "object",
      properties: {
        name: {
          type: "string",
          title: "Name",
          default: "hello",
        },
      },
      required: [],
    };

    const app = createApp(schema);
    const res = await get(app, "/api/extensions/test-ext/settings");
    expect(res.status).toBe(200);

    const body = (await res.json()) as { schema: Record<string, any>; values: Record<string, unknown> };
    expect(body.schema.properties.name.type).toBe("string");
    expect(body.schema.properties.name.dynamicItems).toBeUndefined();
  });

  test("does not mutate the original schema object", async () => {
    registerDynamicItemProvider("test-items", () => ["x", "y", "z"]);

    const originalSchema = {
      type: "object",
      properties: {
        list: {
          type: "array",
          items: { type: "string" },
          availableItems: ["a"],
          dynamicItems: "test-items",
          default: [],
        },
      },
      required: [],
    };

    const app = createApp(originalSchema);
    await get(app, "/api/extensions/test-ext/settings");
    // Original schema should not be modified
    expect(originalSchema.properties.list.availableItems).toEqual(["a"]);
  });
});

describe("extensionRoutes - saving settings", () => {
  test.each([false, true])("keeps the extension's state when it has no row yet (enabled: %p)", async (enabled) => {
    const name = `test-ext-${crypto.randomUUID()}`;
    const registry = createMockRegistry(Type.Object({ topic: Type.String() }), { name, enabled });
    const res = await new Elysia().use(extensionRoutes(() => registry)).handle(
      new Request(`http://localhost/api/extensions/${name}/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: "news" }),
      }),
    );
    expect(res.status).toBe(200);
    const row = getDb().select().from(schema.extensionSettings).where(eq(schema.extensionSettings.name, name)).get();
    expect(row).toMatchObject({ enabled, config: '{"topic":"news"}' });
  });
});
