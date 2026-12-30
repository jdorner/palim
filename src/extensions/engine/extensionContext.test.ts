/**
 * Integration tests for the ctx.workflows.dispatch late-bound dispatch mechanism.
 */

import { describe, expect, test } from "bun:test";
import type { WorkflowDispatchResult } from "@ext/types";
import { buildAbility } from "@src/auth";
import { schema } from "@src/db";
import { getPresentType } from "@src/present";
import { SecretVault } from "@src/secrets/vault";
import { createTestDb } from "@src/test/db";
import { setPrincipal } from "@src/web/auth";
import { EventBus } from "./eventBus";
import { createExtensionContext, setWorkflowDispatchFn, setWorkflowNamesFn } from "./extensionContext";

/** Creates minimal deps for createExtensionContext (only what workflows.dispatch needs). */
function createMinimalDeps() {
  return {
    extensionName: "test-extension",
    workDir: "/tmp/test-work",
    dataDir: "/tmp/test-data",
    extensionsDir: "/tmp/test-extensions",
    toolNameSet: new Set<string>(),
    routeKeySet: new Set<string>(),
    stepTypeNameSet: new Set<string>(),
    triggerTypeNameSet: new Set<string>(),
    connectionTypeNameSet: new Set<string>(),
    eventBus: new EventBus(),
    flowProducer: { addChain: async () => ({ jobs: [] }) } as any,
    runAgentFn: async () => ({ answer: "", state: null, timestamp: Date.now() }),
    database: {} as any,
    sessionStore: {
      create: () => ({ id: "s-1", source: "test", messages: [], createdAt: Date.now(), updatedAt: Date.now() }),
    } as any,
    isExtensionEnabledFn: () => true,
  };
}

describe("ctx.workflows.dispatch", () => {
  describe("late-binding behavior", () => {
    test("throws when dispatch function has not been set", async () => {
      // Reset the module-level dispatch function by setting it to cause the "not initialized" error
      // We simulate the pre-initialization state by creating a fresh context without setting the fn
      // Note: since the module-level state is shared, we need to explicitly unset it
      setWorkflowDispatchFn(null as any);

      const deps = createMinimalDeps();
      const { context } = createExtensionContext(deps);

      await expect(context.workflows.dispatch("any-workflow")).rejects.toThrow("Workflows extension not initialized");
    });

    test("succeeds after dispatch function is set", async () => {
      const mockResult: WorkflowDispatchResult = {
        workflowRunId: "run-123",
        jobIds: ["job-1", "job-2"],
      };

      setWorkflowDispatchFn(async (_name, _payload) => mockResult);

      const deps = createMinimalDeps();
      const { context } = createExtensionContext(deps);

      const result = await context.workflows.dispatch("test-workflow", { key: "value" });
      expect(result).toEqual(mockResult);
    });
  });

  describe("dispatch error handling", () => {
    test("throws when workflow is not found", async () => {
      setWorkflowDispatchFn(async (name) => {
        throw new Error(`Workflow not found: ${name}`);
      });

      const deps = createMinimalDeps();
      const { context } = createExtensionContext(deps);

      await expect(context.workflows.dispatch("nonexistent")).rejects.toThrow("Workflow not found: nonexistent");
    });

    test("throws when workflow is disabled", async () => {
      setWorkflowDispatchFn(async (name) => {
        throw new Error(`Workflow is disabled: ${name}`);
      });

      const deps = createMinimalDeps();
      const { context } = createExtensionContext(deps);

      await expect(context.workflows.dispatch("my-workflow")).rejects.toThrow("Workflow is disabled: my-workflow");
    });
  });

  describe("dispatch passes arguments correctly", () => {
    test("passes name and payload to the dispatch function", async () => {
      let capturedName: string | undefined;
      let capturedPayload: unknown;

      setWorkflowDispatchFn(async (name, payload) => {
        capturedName = name;
        capturedPayload = payload;
        return { workflowRunId: "run-1", jobIds: [] };
      });

      const deps = createMinimalDeps();
      const { context } = createExtensionContext(deps);

      await context.workflows.dispatch("invoice-process", { filePath: "inbox/test.pdf" });

      expect(capturedName).toBe("invoice-process");
      expect(capturedPayload).toEqual({ filePath: "inbox/test.pdf" });
    });

    test("payload defaults to undefined when not provided", async () => {
      let capturedPayload: unknown = "sentinel";

      setWorkflowDispatchFn(async (_name, payload) => {
        capturedPayload = payload;
        return { workflowRunId: "run-1", jobIds: [] };
      });

      const deps = createMinimalDeps();
      const { context } = createExtensionContext(deps);

      await context.workflows.dispatch("simple-workflow");

      expect(capturedPayload).toBeUndefined();
    });
  });
});

describe("ctx.workflows.names", () => {
  test("returns an empty array when the names function has not been set", () => {
    // Simulate the pre-initialization state by unsetting the accessor.
    setWorkflowNamesFn(null as any);

    const deps = createMinimalDeps();
    const { context } = createExtensionContext(deps);

    expect(context.workflows.names()).toEqual([]);
  });

  test("returns the names provided by the accessor after it is set", () => {
    setWorkflowNamesFn(() => ["cleanup", "invoice-process"]);

    const deps = createMinimalDeps();
    const { context } = createExtensionContext(deps);

    expect(context.workflows.names()).toEqual(["cleanup", "invoice-process"]);
  });

  test("reflects the current accessor result on each call (stays live)", () => {
    let names = ["a"];
    setWorkflowNamesFn(() => names);

    const deps = createMinimalDeps();
    const { context } = createExtensionContext(deps);

    expect(context.workflows.names()).toEqual(["a"]);
    names = ["a", "b"];
    expect(context.workflows.names()).toEqual(["a", "b"]);
  });
});

describe("ctx.ui.emit", () => {
  test("broadcasts an extension_ui_event scoped to the extension", () => {
    const messages: unknown[] = [];
    const { context } = createExtensionContext({ ...createMinimalDeps(), broadcastFn: (m) => messages.push(m) });

    context.ui.emit("oauth-status", { state: "abc", status: "complete" });

    expect(messages).toEqual([
      {
        type: "extension_ui_event",
        extension: "test-extension",
        event: "oauth-status",
        data: { state: "abc", status: "complete" },
      },
    ]);
  });

  test("rejects empty and overlong event names", () => {
    const { context } = createExtensionContext({ ...createMinimalDeps(), broadcastFn: () => {} });
    expect(() => context.ui.emit("")).toThrow("1-64 characters");
    expect(() => context.ui.emit("x".repeat(65))).toThrow("1-64 characters");
  });
});

describe("ctx.dynamicItems.invalidate", () => {
  test("broadcasts extension_schemas_changed for the extension", () => {
    const messages: unknown[] = [];
    const { context } = createExtensionContext({ ...createMinimalDeps(), broadcastFn: (m) => messages.push(m) });

    context.dynamicItems.invalidate();

    expect(messages).toEqual([{ type: "extension_schemas_changed", name: "test-extension" }]);
  });
});

describe("ctx.status.setWarnings", () => {
  test("forwards trimmed, de-duplicated, non-blank warnings for the extension", () => {
    const calls: Array<{ name: string; warnings: string[] }> = [];
    const { context } = createExtensionContext({
      ...createMinimalDeps(),
      setWarningsFn: (name, warnings) => calls.push({ name, warnings }),
    });

    context.status.setWarnings([" Workflow missing ", "", "Workflow missing", "  ", "Other"]);
    context.status.setWarnings([]);

    expect(calls).toEqual([
      { name: "test-extension", warnings: ["Workflow missing", "Other"] },
      { name: "test-extension", warnings: [] },
    ]);
  });

  test("is a no-op without a registry callback", () => {
    const { context } = createExtensionContext(createMinimalDeps());
    expect(() => context.status.setWarnings(["x"])).not.toThrow();
  });
});

describe("ctx.secrets.delete / keys", () => {
  test("delete and list only the extension's own secrets", async () => {
    const secretVault = await SecretVault.create({ database: createTestDb(), masterKey: Buffer.alloc(32, 0x11) });
    await secretVault.bulkUpsert("other-extension", { FOREIGN: "x" });
    const { context } = createExtensionContext({ ...createMinimalDeps(), secretVault });

    await context.secrets.set("A_KEY", "1");
    await context.secrets.set("B_KEY", "2");
    expect(await context.secrets.keys()).toEqual(["A_KEY", "B_KEY"]);

    expect(await context.secrets.delete("A_KEY")).toBe(true);
    expect(await context.secrets.delete("A_KEY")).toBe(false);
    expect(await context.secrets.delete("FOREIGN")).toBe(false);
    expect(await context.secrets.keys()).toEqual(["B_KEY"]);
    expect(secretVault.listKeys("other-extension")).toEqual(["FOREIGN"]);
  });

  test("without a vault: keys is empty and delete rejects", async () => {
    const { context } = createExtensionContext(createMinimalDeps());
    expect(await context.secrets.keys()).toEqual([]);
    await expect(context.secrets.delete("A_KEY")).rejects.toThrow("not available");
  });
});

describe("ctx.auth", () => {
  test("returns the id of the principal attached to the request", () => {
    const { context } = createExtensionContext(createMinimalDeps());
    const request = new Request("http://localhost/ext/test-extension/items");
    setPrincipal(request, {
      user: { id: "u1", username: "u1", roles: [], kind: "operator" },
      isAdmin: false,
      permissions: [],
      ability: buildAbility({ userId: "u1", isAdmin: false, permissions: [] }),
      sessionOrigin: "login",
    });

    expect(context.auth.requestUserId(request)).toBe("u1");
  });

  test("requestUsername returns the username of the principal attached to the request", () => {
    const { context } = createExtensionContext(createMinimalDeps());
    const request = new Request("http://localhost/ext/test-extension/items");
    setPrincipal(request, {
      user: { id: "u1", username: "alice", roles: [], kind: "operator" },
      isAdmin: false,
      permissions: [],
      ability: buildAbility({ userId: "u1", isAdmin: false, permissions: [] }),
      sessionOrigin: "login",
    });

    expect(context.auth.requestUsername(request)).toBe("alice");
  });

  test("returns undefined for an unauthenticated request", () => {
    const { context } = createExtensionContext(createMinimalDeps());

    expect(context.auth.requestUserId(new Request("http://localhost/ext/test-extension/items"))).toBeUndefined();
  });
});

describe("ctx.config in a settings:changed handler", () => {
  /** Saves settings the way the settings route does, then emits the event. */
  function saveAndEmit(db: ReturnType<typeof createTestDb>, eventBus: EventBus, values: Record<string, unknown>) {
    db.insert(schema.extensionSettings)
      .values({ name: "test-extension", config: JSON.stringify(values), updatedAt: Date.now() })
      .onConflictDoUpdate({
        target: schema.extensionSettings.name,
        set: { config: JSON.stringify(values), updatedAt: Date.now() },
      })
      .run();
    eventBus.dispatch({ type: "settings:changed", extensionName: "test-extension", values });
  }

  test("reads the saved value, not a stale cache", () => {
    const db = createTestDb();
    const deps = { ...createMinimalDeps(), database: db };
    const { context } = createExtensionContext(deps);
    expect(context.config.get("SERVER", "default")).toBe("default"); // fills the cache
    const seen: unknown[] = [];
    context.events.on("settings:changed", () => {
      seen.push(context.config.get("SERVER"));
    });

    saveAndEmit(db, deps.eventBus, { server: "saved" });

    expect(seen).toEqual(["saved"]);
  });

  test("keeps returning the EXT_* env override after a save", () => {
    const db = createTestDb();
    const deps = { ...createMinimalDeps(), database: db };
    const { context } = createExtensionContext(deps);
    const seen: unknown[] = [];
    context.events.on("settings:changed", () => {
      seen.push(context.config.get("SERVER"));
    });
    process.env.EXT_TEST_EXTENSION_SERVER = "from-env";
    try {
      saveAndEmit(db, deps.eventBus, { server: "saved" });
    } finally {
      delete process.env.EXT_TEST_EXTENSION_SERVER;
    }

    expect(seen).toEqual(["from-env"]);
  });
});

describe("ctx.present.register", () => {
  const definition = { description: "A thing", refHint: "<thing>", summarize: (ref: string) => `Thing ${ref}` };

  test("registers the type under the extension's name and records it for cleanup", () => {
    const { context, loaded } = createExtensionContext(createMinimalDeps());
    expect(context.present.register("thing", definition)).toBe("test-extension:thing");
    expect(getPresentType("test-extension:thing")).toBe(definition);
    expect(loaded.presentTypes.map((pt) => pt.type)).toEqual(["test-extension:thing"]);

    loaded.presentTypes[0]!.unregister();
    expect(getPresentType("test-extension:thing")).toBeUndefined();
  });

  test.each(["Thing", "a:b", "-x", "", "x".repeat(64)])("rejects the name %p", (name) => {
    const { context } = createExtensionContext(createMinimalDeps());
    expect(() => context.present.register(name, definition)).toThrow("is not a valid name");
  });

  test("rejects a type the extension registered already", () => {
    const { context, loaded } = createExtensionContext(createMinimalDeps());
    context.present.register("twice", definition);
    expect(() => context.present.register("twice", definition)).toThrow("already registered");
    for (const pt of loaded.presentTypes) pt.unregister();
  });
});
