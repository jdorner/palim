/**
 * Tests for model provider auto-detection and capability fetching.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createModelProvider, detectAndSetProvider, getModelProvider } from "./models";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

let server: ReturnType<typeof Bun.serve>;
let baseUrl: string;

/** Route handler map keyed by pathname. */
let routes: Map<string, (req: Request) => Response>;

beforeEach(() => {
  routes = new Map();

  server = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      const handler = routes.get(url.pathname);
      if (handler) return handler(req);
      return new Response("Not Found", { status: 404 });
    },
  });

  baseUrl = `http://localhost:${server.port}`;
});

afterEach(() => {
  server.stop(true);
});

// ---------------------------------------------------------------------------
// createModelProvider("llama-swap")
// ---------------------------------------------------------------------------

describe("createModelProvider (llama-swap)", () => {
  test("extracts context window and vision from upstream models endpoint", async () => {
    routes.set("/upstream/test-model/models", () =>
      Response.json({
        models: [
          {
            name: "TestModel.gguf",
            model: "TestModel.gguf",
            capabilities: ["completion", "multimodal"],
          },
        ],
        data: [
          {
            id: "TestModel.gguf",
            object: "model",
            meta: { n_ctx: 131072, n_ctx_train: 131072, n_embd: 2048 },
          },
        ],
      }),
    );

    const provider = createModelProvider("llama-swap", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("test-model");

    expect(caps.contextWindow).toBe(131072);
    expect(caps.vision).toBe(true);
  });

  test("returns vision false when capabilities lack multimodal", async () => {
    routes.set("/upstream/text-model/models", () =>
      Response.json({
        models: [{ name: "TextOnly.gguf", model: "TextOnly.gguf", capabilities: ["completion"] }],
        data: [{ id: "TextOnly.gguf", object: "model", meta: { n_ctx: 8192 } }],
      }),
    );

    const provider = createModelProvider("llama-swap", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("text-model");

    expect(caps.contextWindow).toBe(8192);
    expect(caps.vision).toBe(false);
  });

  test("reads context_length and input_modalities from OpenRouter-style responses", async () => {
    routes.set("/upstream/gufo/models", () =>
      Response.json({
        object: "list",
        data: [
          {
            id: "gufo",
            object: "model",
            created: 1796397600,
            owned_by: "gufo",
            context_length: 262144,
            architecture: { input_modalities: ["text", "image"] },
          },
        ],
      }),
    );

    const provider = createModelProvider("llama-swap", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("gufo");

    expect(caps.contextWindow).toBe(262144);
    expect(caps.vision).toBe(true);
  });

  test("returns vision false when input_modalities lack image", async () => {
    routes.set("/upstream/text-only/models", () =>
      Response.json({
        object: "list",
        data: [{ id: "text-only", object: "model", architecture: { input_modalities: ["text"] } }],
      }),
    );

    const provider = createModelProvider("llama-swap", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("text-only");

    expect(caps.contextWindow).toBeNull();
    expect(caps.vision).toBe(false);
  });

  test("returns nulls when endpoint returns 404", async () => {
    const provider = createModelProvider("llama-swap", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("missing-model");

    expect(caps.contextWindow).toBeNull();
    expect(caps.vision).toBeNull();
  });

  test("returns nulls when endpoint is unreachable", async () => {
    const provider = createModelProvider("llama-swap", "http://localhost:1/v1");
    const caps = await provider.fetchCapabilities("any");

    expect(caps.contextWindow).toBeNull();
    expect(caps.vision).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// createModelProvider("llamacpp")
// ---------------------------------------------------------------------------

describe("createModelProvider (llamacpp)", () => {
  test("extracts capabilities from /v1/models response by model ID", async () => {
    routes.set("/v1/models", () =>
      Response.json({
        models: [
          { name: "ModelA.gguf", model: "ModelA.gguf", capabilities: ["completion"] },
          { name: "ModelB.gguf", model: "ModelB.gguf", capabilities: ["completion", "multimodal"] },
        ],
        data: [
          { id: "ModelA.gguf", object: "model", meta: { n_ctx: 4096 } },
          { id: "ModelB.gguf", object: "model", meta: { n_ctx: 262144 } },
        ],
      }),
    );

    const provider = createModelProvider("llamacpp", `${baseUrl}/v1`);

    const capsA = await provider.fetchCapabilities("ModelA.gguf");
    expect(capsA.contextWindow).toBe(4096);
    expect(capsA.vision).toBe(false);

    const capsB = await provider.fetchCapabilities("ModelB.gguf");
    expect(capsB.contextWindow).toBe(262144);
    expect(capsB.vision).toBe(true);
  });

  test("falls back to first entry when model ID not found", async () => {
    routes.set("/v1/models", () =>
      Response.json({
        models: [{ name: "Only.gguf", model: "Only.gguf", capabilities: ["completion", "multimodal"] }],
        data: [{ id: "Only.gguf", object: "model", meta: { n_ctx: 65536 } }],
      }),
    );

    const provider = createModelProvider("llamacpp", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("nonexistent");

    expect(caps.contextWindow).toBe(65536);
    expect(caps.vision).toBe(true);
  });

  test("returns nulls when endpoint fails", async () => {
    routes.set("/v1/models", () => new Response("Internal Error", { status: 500 }));

    const provider = createModelProvider("llamacpp", `${baseUrl}/v1`);
    const caps = await provider.fetchCapabilities("any");

    expect(caps.contextWindow).toBeNull();
    expect(caps.vision).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectAndSetProvider
// ---------------------------------------------------------------------------

describe("detectAndSetProvider", () => {
  test("detects llama-swap -> llama-swap provider", async () => {
    routes.set("/v1/models", () =>
      Response.json({
        object: "list",
        data: [{ id: "q3.6-moe", object: "model", owned_by: "llama-swap" }],
      }),
    );

    const provider = await detectAndSetProvider(`${baseUrl}/v1`);

    expect(provider.name).toBe("llama-swap");
    expect(getModelProvider().name).toBe("llama-swap");
  });

  test("detects direct llama.cpp -> llamacpp provider", async () => {
    routes.set("/v1/models", () =>
      Response.json({
        object: "list",
        data: [{ id: "direct-model", object: "model", owned_by: "llamacpp", meta: { n_ctx: 131072 } }],
      }),
    );

    const provider = await detectAndSetProvider(`${baseUrl}/v1`);

    expect(provider.name).toBe("llamacpp");
    expect(getModelProvider().name).toBe("llamacpp");
  });

  test("throws when models endpoint is unreachable", async () => {
    await expect(detectAndSetProvider("http://localhost:1/v1")).rejects.toThrow();
  });

  test("throws when models endpoint returns error status", async () => {
    routes.set("/v1/models", () => new Response("Service Unavailable", { status: 503 }));

    await expect(detectAndSetProvider(`${baseUrl}/v1`)).rejects.toThrow("Failed to fetch models for detection");
  });

  test("falls back to the llamacpp provider when no models returned", async () => {
    routes.set("/v1/models", () =>
      Response.json({
        object: "list",
        data: [],
      }),
    );

    const provider = await detectAndSetProvider(`${baseUrl}/v1`);

    expect(provider.name).toBe("llamacpp");
  });
});

// ---------------------------------------------------------------------------
// getModelForIntent
// ---------------------------------------------------------------------------

import { normalizeContext } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { MODEL_INTENTS, REASONING_LEVELS, type ReasoningLevel } from "@shared/models";
import { appConfig, getDb } from "@src/db";
import { buildModelConfig, getModelForIntent, getReasoningLevel, thinkingLevelFor } from "./models";

describe("getModelForIntent", () => {
  beforeEach(() => {
    // Ensure DB is initialized (migrations run on first call)
    getDb();

    // Set up a mock endpoint so buildModelConfig can resolve capabilities
    routes.set("/v1/models", () =>
      Response.json({
        data: [
          { id: "default-model", object: "model", meta: { n_ctx: 8192 } },
          { id: "vision-model", object: "model", meta: { n_ctx: 16384 } },
          { id: "embed-model", object: "model", meta: { n_ctx: 2048 } },
        ],
        models: [
          { name: "default-model", model: "default-model", capabilities: ["completion"] },
          { name: "vision-model", model: "vision-model", capabilities: ["completion", "multimodal"] },
          { name: "embed-model", model: "embed-model", capabilities: ["completion"] },
        ],
      }),
    );

    // Detect provider so buildModelConfig uses our mock server
    return detectAndSetProvider(`${baseUrl}/v1`).then(() => {
      // Set up a default model
      appConfig.set("selected_model", "default-model");
      // Clear any intent overrides
      appConfig.remove("selected_model:vision");
      appConfig.remove("selected_model:embedding");
      appConfig.remove("model_reasoning_level:chat");
      appConfig.remove("model_reasoning_level:vision");
    });
  });

  test("chat intent returns the default model", async () => {
    const result = await getModelForIntent("chat");

    expect(result.modelId).toBe("default-model");
    expect(result.model.id).toBe("default-model");
    expect(result.model.api).toBe("openai-completions");
  });

  test("vision intent with override returns the vision model", async () => {
    appConfig.set("selected_model:vision", "vision-model");

    const result = await getModelForIntent("vision");

    expect(result.modelId).toBe("vision-model");
    expect(result.model.id).toBe("vision-model");
  });

  test("vision intent without override falls back to default model", async () => {
    await expect(getModelForIntent("vision")).rejects.toThrow();
  });

  test("embedding intent with override returns the embedding model", async () => {
    appConfig.set("selected_model:embedding", "embed-model");

    const result = await getModelForIntent("embedding");

    expect(result.modelId).toBe("embed-model");
    expect(result.model.id).toBe("embed-model");
  });

  test("embedding intent without override falls back to default model", async () => {
    const result = await getModelForIntent("embedding");

    expect(result.modelId).toBe("default-model");
    expect(result.model.id).toBe("default-model");
  });

  test("MODEL_INTENTS contains all valid intents", () => {
    expect(MODEL_INTENTS).toContain("chat");
    expect(MODEL_INTENTS).toContain("vision");
    expect(MODEL_INTENTS).toContain("embedding");
    expect(MODEL_INTENTS.length).toBe(3);
  });

  test("the thinking level follows the intent's own reasoning level", async () => {
    appConfig.set("model_reasoning_level:chat", "high");
    appConfig.set("model_reasoning_level:vision", "low");
    appConfig.set("selected_model:vision", "vision-model");

    expect((await getModelForIntent("chat")).thinkingLevel).toBe("high");
    expect((await getModelForIntent("vision")).thinkingLevel).toBe("low");
    expect((await getModelForIntent("embedding")).thinkingLevel).toBe("off");
  });

  test("unset or unknown reasoning levels fall back to default", () => {
    expect(getReasoningLevel("chat")).toBe("default");
    appConfig.set("model_reasoning_level:chat", "true");
    expect(getReasoningLevel("chat")).toBe("default");
    expect(getReasoningLevel("embedding")).toBe("default");
  });
});

// ---------------------------------------------------------------------------
// What pi-ai sends for each reasoning level
// ---------------------------------------------------------------------------

/**
 * Builds the model and thinking level for a reasoning level the way the
 * queues do and returns the `reasoning_effort` pi-ai would put in the
 * request body (the request itself is stopped before it is sent).
 */
async function sentReasoningEffort(level: ReasoningLevel): Promise<unknown> {
  const model = await buildModelConfig("default-model", level);
  const thinkingLevel = thinkingLevelFor(level);
  let payload: Record<string, unknown> | undefined;
  const stream = streamSimple(model, normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }] }), {
    apiKey: "test",
    // Mirrors pi-agent-core: the "off" level is passed as no reasoning at all.
    reasoning: thinkingLevel === "off" ? undefined : thinkingLevel,
    onPayload: (p) => {
      payload = p as Record<string, unknown>;
      throw new Error("stop before sending");
    },
  });
  for await (const _ of stream) {
    // drain until the stopped request ends the stream
  }
  if (!payload) throw new Error("no payload captured");
  return payload.reasoning_effort;
}

describe("reasoning level in the request", () => {
  beforeEach(() => {
    routes.set("/v1/models", () =>
      Response.json({ data: [{ id: "default-model", object: "model", meta: { n_ctx: 8192 } }] }),
    );
    return detectAndSetProvider(`${baseUrl}/v1`);
  });

  test.each([
    ["default", undefined],
    ["off", "none"],
    ["minimal", "minimal"],
    ["low", "low"],
    ["medium", "medium"],
    ["high", "high"],
    ["xhigh", "xhigh"],
  ] as const)("%s sends reasoning_effort %p", async (level, expected) => {
    expect(await sentReasoningEffort(level)).toBe(expected);
  });

  test("every reasoning level is covered", () => {
    expect(REASONING_LEVELS).toEqual(["default", "off", "minimal", "low", "medium", "high", "xhigh"]);
  });
});
