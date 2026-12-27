/**
 * Tests for {@link runAgent}: what it sends to the LLM and leaves in the
 * session, and cancelling it through the job's abort signal (the in-flight LLM
 * request is aborted and the run throws the abort reason).
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import { Type } from "@sinclair/typebox";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import type { QueueJob } from "@src/queue";
import { SessionStore, setSessionStoreForTests } from "@src/session";
import { runAgent } from "./agentProcessor";

/** A fake OpenAI endpoint that streams {@link deltas} for every request and never finishes the answer. */
let server: ReturnType<typeof Bun.serve>;
/** Resolvers waiting for the next LLM request to arrive. */
let requestArrived: (() => void)[] = [];
/** Deltas the endpoint streams before it stalls; without any, it does not respond at all. */
let deltas: object[] = [];
/** Complete responses for the next requests, in order; once used up, the endpoint stalls as described above. */
let responses: (() => Response)[] = [];
/** Body and headers of every request, in order. */
let requests: { body: Record<string, any>; headers: Headers }[] = [];
/** Requests whose client went away (the abort reached the network). */
let requestsAborted = 0;

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      requests.push({ body: (await req.clone().json()) as Record<string, any>, headers: req.headers });
      const response = responses.shift();
      if (response) return response();
      for (const resolve of requestArrived) resolve();
      requestArrived = [];
      req.signal.addEventListener("abort", () => requestsAborted++, { once: true });
      // Hold the request open until the client aborts it.
      if (deltas.length === 0) return new Promise<Response>(() => {});
      const body = deltas
        .map((delta) => `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta }] })}\n\n`)
        .join("");
      return new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(new TextEncoder().encode(body)),
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
});

afterAll(() => {
  server.stop(true);
});

let ctx: TestDb;
let sessions: SessionStore;

beforeEach(() => {
  ctx = createTestDb();
  sessions = new SessionStore(ctx.db);
  setSessionStoreForTests(sessions);
  requestsAborted = 0;
  deltas = [];
  responses = [];
  requests = [];
});

afterEach(() => {
  setSessionStoreForTests(null);
  ctx.sqlite.close();
});

/** A model pointing at the fake endpoint. */
function fakeModel(): Model<"openai-completions"> {
  return {
    id: "fake",
    name: "fake",
    api: "openai-completions",
    provider: "openai",
    baseUrl: `http://localhost:${server.port}/v1`,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 8192,
    maxTokens: 1024,
    compat: { supportsDeveloperRole: false },
  };
}

/** A job with an abort controller and recorded logs. */
function fakeJob() {
  const controller = new AbortController();
  const logs: string[] = [];
  const job: QueueJob<unknown> = {
    id: "job-1",
    name: "test",
    data: {},
    attemptsMade: 0,
    signal: controller.signal,
    log: async (message) => {
      logs.push(message);
    },
  };
  return { job, controller, logs };
}

/** A finished streamed answer made of one delta. */
function answer(delta: object, finishReason: string): () => Response {
  const chunks = [
    { index: 0, delta },
    { index: 0, delta: {}, finish_reason: finishReason },
  ];
  const body = chunks.map((choice) => `data: ${JSON.stringify({ id: "c1", choices: [choice] })}\n\n`).join("");
  return () => new Response(`${body}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

/** A tool that repeats its input. */
const echoTool: AgentTool = {
  name: "echo",
  label: "Echo",
  description: "Repeats the text",
  parameters: Type.Object({ text: Type.String() }, { additionalProperties: false }),
  execute: async (_id, params) => ({
    content: [{ type: "text", text: `echo: ${(params as { text: string }).text}` }],
    details: {},
  }),
};

describe("runAgent", () => {
  /** Runs the agent with the echo tool on a session. */
  function run(sessionId: string, model = fakeModel()) {
    return runAgent(fakeJob().job, {
      model,
      tools: ["echo"],
      toolResolver: (name) => (name === "echo" ? echoTool : undefined),
      apiKey: "test",
      systemPrompt: "You are a test.",
      thinkingLevel: "off",
      sessionId,
    });
  }

  /** A session with one user message. */
  function newSession(): string {
    const session = sessions.create({ source: "test", sourceId: crypto.randomUUID() });
    sessions.append(session.id, { role: "user", content: "Hello", timestamp: Date.now() });
    return session.id;
  }

  const roles = (sessionId: string) => sessions.getMessages(sessionId).map((m) => m.role);

  test("sends the system prompt and the tools, runs the tool, and stores only what the run added", async () => {
    const sessionId = newSession();
    const call = { index: 0, id: "t1", type: "function", function: { name: "echo", arguments: '{"text":"hi"}' } };
    responses = [answer({ tool_calls: [call] }, "tool_calls"), answer({ content: "Done" }, "stop")];

    expect((await run(sessionId)).answer).toBe("Done");

    expect(requests).toHaveLength(2);
    for (const { body } of requests) {
      expect(body.messages[0]).toEqual({ role: "system", content: "You are a test." });
      expect(body.messages.filter((m: { role: string }) => m.role === "system")).toHaveLength(1);
      expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(["echo"]);
    }
    expect(requests[1]!.body.messages.at(-1)).toMatchObject({ role: "tool", content: "echo: hi" });
    expect(roles(sessionId)).toEqual(["user", "assistant", "toolResult", "assistant"]);
  });

  test("a second run sends the stored conversation once", async () => {
    const sessionId = newSession();
    responses = [answer({ content: "One" }, "stop"), answer({ content: "Two" }, "stop")];
    await run(sessionId);
    sessions.append(sessionId, { role: "user", content: "Again", timestamp: Date.now() });
    await run(sessionId);

    expect(requests[1]!.body.messages.map((m: { role: string }) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(roles(sessionId)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  test("repeats a request the endpoint answers with 503", async () => {
    const unavailable = () => new Response("loading", { status: 503, headers: { "retry-after-ms": "1" } });
    responses = [unavailable, unavailable, answer({ content: "Ready" }, "stop")];
    expect((await run(newSession())).answer).toBe("Ready");
    expect(requests).toHaveLength(3);
  });

  test("leaves the answer length to the model's limit, however full the context looks", async () => {
    const sessionId = newSession();
    sessions.append(sessionId, { role: "user", content: "word ".repeat(10_000), timestamp: Date.now() });
    responses = [answer({ content: "Ok" }, "stop")];
    await run(sessionId);
    expect(requests[0]!.body.max_completion_tokens).toBe(1024);
  });

  test("does not present itself as pi to OpenRouter", async () => {
    responses = [answer({ content: "Ok" }, "stop")];
    // pi-ai recognizes OpenRouter by this part of the URL.
    await run(newSession(), { ...fakeModel(), baseUrl: `http://localhost:${server.port}/openrouter.ai/v1` });
    expect(requests[0]!.headers.get("x-openrouter-title")).toBeNull();
    expect(requests[0]!.headers.get("http-referer")).toBeNull();
  });
});

describe("runAgent cancellation", () => {
  test("aborting the job's signal mid-request fails the run with the reason", async () => {
    const session = sessions.create({ source: "test", sourceId: "cancel-mid-request" });
    sessions.append(session.id, { role: "user", content: "Hello", timestamp: Date.now() });
    const { job, controller, logs } = fakeJob();
    const arrived = new Promise<void>((resolve) => requestArrived.push(resolve));

    const run = runAgent(job, {
      model: fakeModel(),
      tools: [],
      apiKey: "test",
      systemPrompt: "Test",
      thinkingLevel: "off",
      sessionId: session.id,
    });
    await arrived;
    controller.abort(new Error("Cancelled by alice"));

    await expect(run).rejects.toThrow("Cancelled by alice");
    expect(logs.at(-1)).toBe("**Error:** Cancelled by alice");
    // The request itself was aborted, not left running in the background.
    await Bun.sleep(20);
    expect(requestsAborted).toBe(1);
    // A cancelled run appends nothing to the session.
    expect(sessions.getMessages(session.id)).toHaveLength(1);
  });

  test("an already aborted signal fails the run before any LLM request", async () => {
    const session = sessions.create({ source: "test", sourceId: "cancel-before-start" });
    sessions.append(session.id, { role: "user", content: "Hello", timestamp: Date.now() });
    const { job, controller, logs } = fakeJob();
    controller.abort(new Error("Cancelled by bob"));
    let requested = false;
    requestArrived.push(() => {
      requested = true;
    });

    await expect(
      runAgent(job, {
        model: fakeModel(),
        tools: [],
        apiKey: "test",
        systemPrompt: "Test",
        thinkingLevel: "off",
        sessionId: session.id,
      }),
    ).rejects.toThrow("Cancelled by bob");
    expect(logs.at(-1)).toBe("**Error:** Cancelled by bob");
    expect(requested).toBe(false);
    requestArrived = [];
  });

  /** Runs the agent on a queue, cancels it once the last delta arrived, and returns the session's messages. */
  async function cancelMidAnswer(queue: "chat" | "agents") {
    const session = sessions.create({ source: "test", sourceId: `cancel-mid-answer-${queue}` });
    sessions.append(session.id, { role: "user", content: "Hello", timestamp: Date.now() });
    const { job, controller } = fakeJob();
    let updates = 0;
    const run = runAgent(
      job,
      {
        model: fakeModel(),
        tools: [],
        apiKey: "test",
        systemPrompt: "Test",
        thinkingLevel: "off",
        sessionId: session.id,
        queue,
      },
      (event) => {
        if (event.type !== "message_update" || !event.assistantMessageEvent.type.endsWith("_delta")) return;
        if (++updates === deltas.length) controller.abort(new Error("Cancelled by alice"));
      },
    );
    await expect(run).rejects.toThrow("Cancelled by alice");
    return sessions.getMessages(session.id);
  }

  const toolCallDelta = {
    tool_calls: [{ index: 0, id: "t1", type: "function", function: { name: "exec", arguments: '{"comm' } }],
  };

  test("a cancelled chat answer stays in the session, without its unfinished tool call", async () => {
    deltas = [{ content: "Apples " }, { content: "are" }, toolCallDelta];
    const messages = await cancelMidAnswer("chat");
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "Apples are" }],
      stopReason: "aborted",
    });
  });

  test("a chat answer cancelled before any text leaves nothing in the session", async () => {
    deltas = [toolCallDelta];
    expect(await cancelMidAnswer("chat")).toHaveLength(1);
  });

  test("other queues do not keep a cancelled answer", async () => {
    deltas = [{ content: "Apples are" }];
    expect(await cancelMidAnswer("agents")).toHaveLength(1);
  });
});
