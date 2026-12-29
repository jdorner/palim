import { describe, expect, test } from "bun:test";
import { Client, StreamableHTTPClientTransport, type VersionNegotiationOptions } from "@modelcontextprotocol/client";
import { FailureLimiter } from "@src/web/failureLimiter";
import { createAllowCheck } from "./allowList";
import { type EndpointState, handleMcpRequest, safeEqual } from "./endpoint";
import type { ToolDeps } from "./tools";
import type { WorkflowsClient } from "./workflowsClient";

const URL_ = "http://localhost:3000/ext/mcp-server/mcp";
const INFO = { name: "palim", version: "0.0.0-test" };

const client: WorkflowsClient = {
  listWorkflows: async () => [
    {
      name: "motd",
      trigger: { type: "manual" },
      approval: { state: "approved" },
      autoStart: true,
      stepCount: 1,
      activeRuns: 0,
      completedRuns: 0,
      failedRuns: 0,
    },
  ],
  listLoadErrors: async () => [],
  getWorkflow: async () => {
    throw new Error("unused");
  },
  startWorkflow: async () => ({ workflowRunId: "r-1" }),
  getRun: async () => {
    throw new Error("unused");
  },
  signalStep: async () => ({}),
};

function state(overrides: Partial<EndpointState> = {}): EndpointState {
  const deps: ToolDeps = {
    client,
    isAllowed: createAllowCheck([]),
    allowsAll: true,
    maxResultChars: 1000,
    runUrl: (wf, id) => `http://localhost:3000/#/workflows/${wf}/runs/${id}`,
  };
  return {
    token: "s3cret",
    clientAddress: "10.0.0.1",
    failures: new FailureLimiter({ max: 60 }),
    allowedOrigins: ["http://localhost:3000"],
    toolDeps: () => deps,
    ...overrides,
  };
}

function post(headers: Record<string, string>, body: unknown = { jsonrpc: "2.0", id: 1, method: "tools/list" }) {
  return new Request(URL_, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
  });
}

describe("handleMcpRequest guards", () => {
  test("rejects a missing or wrong token", async () => {
    expect((await handleMcpRequest(post({}), state(), INFO)).status).toBe(401);
    expect((await handleMcpRequest(post({ Authorization: "Bearer nope" }), state(), INFO)).status).toBe(401);
  });

  test("answers 503 while no token is configured", async () => {
    const res = await handleMcpRequest(post({ Authorization: "Bearer s3cret" }), state({ token: null }), INFO);
    expect(res.status).toBe(503);
  });

  test("answers 503 when the run-as user is unusable", async () => {
    const res = await handleMcpRequest(
      post({ Authorization: "Bearer s3cret" }),
      state({ toolDeps: () => ({ unavailable: "no run-as user" }) }),
      INFO,
    );
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { message: string } }).error.message).toBe("no run-as user");
  });

  test("rejects foreign browser origins, allows the own origin", async () => {
    const foreign = post({ Authorization: "Bearer s3cret", Origin: "http://evil.example" });
    expect((await handleMcpRequest(foreign, state(), INFO)).status).toBe(403);
    const own = post({ Authorization: "Bearer s3cret", Origin: "http://localhost:3000" });
    expect((await handleMcpRequest(own, state(), INFO)).status).not.toBe(403);
  });

  test("only POST is served", async () => {
    const res = await handleMcpRequest(new Request(URL_, { method: "GET" }), state(), INFO);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });
});

describe("handleMcpRequest request limit", () => {
  const right = { Authorization: "Bearer s3cret" };

  test("a client with wrong tokens is blocked, also with the right one; others are not", async () => {
    const failures = new FailureLimiter({ max: 2 });
    const guess = () => handleMcpRequest(post({ Authorization: "Bearer nope" }), state({ failures }), INFO);
    expect((await guess()).status).toBe(401);
    expect((await guess()).status).toBe(401);

    const blocked = await handleMcpRequest(post(right), state({ failures }), INFO);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    const other = await handleMcpRequest(post(right), state({ failures, clientAddress: "10.0.0.2" }), INFO);
    expect(other.status).toBe(200);
  });

  test("refusals that are not about the token do not count", async () => {
    const failures = new FailureLimiter({ max: 1 });
    const refused: [number, Request, Partial<EndpointState>][] = [
      [405, new Request(URL_, { method: "GET" }), {}],
      [403, post({ Origin: "http://evil.example" }), {}],
      [503, post(right), { token: null }],
      [503, post(right), { toolDeps: () => ({ unavailable: "no run-as user" }) }],
    ];
    for (const [status, request, overrides] of refused) {
      expect((await handleMcpRequest(request, state({ failures, ...overrides }), INFO)).status).toBe(status);
    }
    expect((await handleMcpRequest(post(right), state({ failures }), INFO)).status).toBe(200);
  });
});

// "legacy" is the 2025 `initialize` handshake of older clients, the pin is protocol 2026-07-28.
const ERAS: [string, VersionNegotiationOptions][] = [
  ["2025-11-25", { mode: "legacy" }],
  ["2026-07-28", { mode: { pin: "2026-07-28" } }],
];

describe.each(ERAS)("MCP round trip (SDK client, protocol %s)", (version, versionNegotiation) => {
  const replyTypes: string[] = [];

  async function connect(token: string) {
    const mcp = new Client({ name: "test", version: "1" }, { versionNegotiation });
    const transport = new StreamableHTTPClientTransport(new URL(URL_), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: async (input, init) => {
        const res = await handleMcpRequest(new Request(String(input), init), state(), INFO);
        replyTypes.push(res.headers.get("content-type") ?? "");
        return res;
      },
    });
    await mcp.connect(transport);
    return mcp;
  }

  test("initializes, lists tools, and calls one", async () => {
    const mcp = await connect("s3cret");
    try {
      expect(mcp.getNegotiatedProtocolVersion()).toBe(version);
      expect(mcp.getServerVersion()).toMatchObject(INFO);
      const { tools } = await mcp.listTools();
      expect(tools.map((t) => t.name)).toEqual([
        "list_workflows",
        "get_workflow",
        "start_workflow",
        "get_run",
        "list_runs",
        "signal_run",
      ]);
      const result = await mcp.callTool({ name: "start_workflow", arguments: { name: "motd" } });
      expect(result.isError).toBeFalsy();
      const content = result.content as { type: string; text: string }[];
      expect(JSON.parse(content[0]?.text ?? "null").runId).toBe("r-1");
    } finally {
      await mcp.close();
    }
  });

  test("publishes JSON Schema inputs and validates arguments", async () => {
    const mcp = await connect("s3cret");
    try {
      const { tools } = await mcp.listTools();
      const getRun = tools.find((t) => t.name === "get_run");
      expect(getRun?.inputSchema.required).toEqual(["runId"]);
      expect(getRun?.inputSchema.properties?.waitSeconds).toMatchObject({ type: "number", maximum: 30 });

      const tooLong = await mcp.callTool({ name: "get_run", arguments: { runId: "r", waitSeconds: 99 } });
      expect(tooLong.isError).toBe(true);
      const missing = await mcp.callTool({ name: "start_workflow", arguments: {} });
      expect(missing.isError).toBe(true);
    } finally {
      await mcp.close();
    }
  });

  test("replies are plain JSON, not SSE streams", () => {
    expect(replyTypes.length).toBeGreaterThan(0);
    expect(replyTypes.filter((t) => t.includes("text/event-stream"))).toEqual([]);
  });

  test("a wrong token fails the connection", async () => {
    await expect(connect("wrong")).rejects.toThrow();
  });
});

test("safeEqual", () => {
  expect(safeEqual("a", "a")).toBe(true);
  expect(safeEqual("a", "ab")).toBe(false);
});
