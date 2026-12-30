import { describe, expect, test } from "bun:test";
import type { ExtensionContext, IdentityApi } from "@ext/types";
import { createExtension } from "./index";

/** Fake context: one run-as user whose usability the test toggles. */
async function setup() {
  const state = { usable: true, mints: 0 };
  const warningCalls: string[][] = [];
  const routeOptions: unknown[] = [];
  let handler: ((ctx: { request: Request }) => Promise<Response>) | undefined;

  const identity: IdentityApi = {
    usernameOf: () => undefined,
    listOperatorUsernames: () => (state.usable ? ["mcp"] : []),
    mintToken: (name) => {
      if (!state.usable || name !== "mcp") return null;
      state.mints++;
      return `user-token-${state.mints}`;
    },
    registerOwnerCounter: () => () => {},
  };
  const config: Record<string, unknown> = { RUN_AS_USER: "mcp", ALLOWED_WORKFLOWS: [] };
  const ctx = {
    log: { info() {}, warn() {}, error() {}, debug() {} },
    internal: { identity },
    config: { get: (key: string, fallback?: unknown) => config[key] ?? fallback },
    urls: {
      origin: "http://localhost:3000",
      base: "http://localhost:3000/ext/mcp-server",
      public: "http://localhost:3000",
    },
    status: { setWarnings: (w: string[]) => warningCalls.push(w) },
    secrets: { get: async () => "s3cret" },
    events: { on() {} },
    dynamicItems: { register() {} },
    workflows: { names: () => [] },
    routes: {
      register: (method: string, _path: string, h: typeof handler, options: unknown) => {
        routeOptions.push(options);
        if (method === "POST") handler = h;
      },
    },
  } as unknown as ExtensionContext;

  const ext = createExtension();
  await ext.initialize(ctx);

  if (!handler) throw new Error("POST /mcp not registered");
  const post = handler;
  const request = (token = "s3cret") =>
    post({
      request: new Request("http://localhost:3000/ext/mcp-server/mcp", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    });
  return { state, warningCalls, request, routeOptions };
}

describe("run-as user warnings", () => {
  test("a request after disabling the user raises the warning, re-enabling clears it", async () => {
    const { state, warningCalls, request } = await setup();
    expect(warningCalls).toEqual([[]]);

    expect((await request()).status).toBe(200);
    expect(warningCalls).toHaveLength(1);

    state.usable = false;
    expect((await request()).status).toBe(503);
    expect(warningCalls).toHaveLength(2);
    expect(warningCalls[1]?.[0]).toContain('Run-as user "mcp"');

    expect((await request()).status).toBe(503);
    expect(warningCalls).toHaveLength(2);

    state.usable = true;
    expect((await request()).status).toBe(200);
    expect(warningCalls).toHaveLength(3);
    expect(warningCalls[2]).toEqual([]);
  });
});

describe("run-as token", () => {
  test("is minted once and reused across requests", async () => {
    const { state, request } = await setup();
    for (let i = 0; i < 4; i++) expect((await request()).status).toBe(200);
    expect(state.mints).toBe(1);
  });

  test("is minted again after the user was unusable", async () => {
    const { state, request } = await setup();
    expect((await request()).status).toBe(200);
    state.usable = false;
    expect((await request()).status).toBe(503);
    state.usable = true;
    expect((await request()).status).toBe(200);
    expect(state.mints).toBe(2);
  });
});

describe("request limit", () => {
  test("every route is exempt from the server's limit for requests without a login", async () => {
    const { routeOptions } = await setup();
    expect(routeOptions).toHaveLength(3);
    for (const options of routeOptions) expect(options).toMatchObject({ public: true, rateLimit: false });
  });

  test("requests with the right token are unlimited, 60 wrong ones block the client", async () => {
    const { request } = await setup();
    for (let i = 0; i < 100; i++) expect((await request()).status).toBe(200);
    for (let i = 0; i < 60; i++) expect((await request("guess")).status).toBe(401);
    expect((await request()).status).toBe(429);
  });
});
