/**
 * Tests for the public webhook receiver (`POST /ext/webhooks/receive/:slug`):
 * each auth type, the payload size cap, the development-only gate for
 * `authType: "none"`, and the emitted event.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import type { ExtensionContext } from "@ext/types";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import { createExtension } from "./index";
import { initStore, insertWebhook } from "./store";
import type { WebhookRegistration } from "./types";

type Handler = (reqCtx: unknown) => Promise<Response>;

const SECRET = "s3cret-value";

/** Loads the webhooks extension against a test database with a fake context. */
async function loadWebhooks(config: Record<string, unknown> = {}) {
  const routes = new Map<string, Handler>();
  const events: { type: string; context: Record<string, unknown> }[] = [];
  const ctx = {
    log: { info() {}, warn() {}, error() {}, debug() {} },
    db: testDb.db,
    config: { get: (key: string) => config[key] },
    routes: { register: (method: string, path: string, handler: Handler) => routes.set(`${method} ${path}`, handler) },
    events: { emit: (event: { type: string; context: Record<string, unknown> }) => events.push(event) },
    auth: { requestUserId: () => undefined },
    messaging: { broadcast() {} },
  } as unknown as ExtensionContext;
  const extension = createExtension();
  await extension.initialize(ctx);
  loaded.push(extension);

  /** Posts `body` to a webhook's receiver with the given headers. */
  async function receive(slug: string, body: string, headers: Record<string, string> = {}): Promise<Response> {
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return routes.get("POST /receive/:slug")!({
      params: { slug },
      request: new Request(`http://localhost/ext/webhooks/receive/${slug}`, { method: "POST", body, headers }),
      headers: lower,
    });
  }
  return { receive, events };
}

/** Registers a webhook directly in the store. */
function addWebhook(overrides: Partial<WebhookRegistration>): void {
  insertWebhook({
    slug: "hook",
    name: "Hook",
    authType: "bearer",
    secret: SECRET,
    headerName: "Authorization",
    enabled: true,
    createdAt: 0,
    createdByUserId: "alice",
    ...overrides,
  });
}

/** The `sha256=<hex>` HMAC of `body` under `secret`. */
function sign(body: string, secret = SECRET): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

let testDb: TestDb;
const loaded: { shutdown?: () => Promise<void> | void }[] = [];

beforeEach(() => {
  testDb = createTestDb();
  // The store keeps its database at module level; bind it before rows are added.
  initStore(testDb.db as never);
});

afterEach(async () => {
  for (const extension of loaded.splice(0)) await extension.shutdown?.();
  testDb.sqlite.close();
});

describe("webhook receiver: lookup", () => {
  test("answers 404 for an unknown webhook", async () => {
    const { receive, events } = await loadWebhooks();
    expect((await receive("missing", "{}")).status).toBe(404);
    expect(events).toEqual([]);
  });

  test("answers 403 for a disabled webhook, before checking auth", async () => {
    addWebhook({ enabled: false });
    const { receive, events } = await loadWebhooks();
    expect((await receive("hook", "{}", { Authorization: `Bearer ${SECRET}` })).status).toBe(403);
    expect(events).toEqual([]);
  });
});

describe("webhook receiver: bearer", () => {
  test.each([`Bearer ${SECRET}`, `bearer ${SECRET}`, SECRET])(
    "accepts %p and emits the parsed payload",
    async (header) => {
      addWebhook({ authType: "bearer" });
      const { receive, events } = await loadWebhooks();

      const res = await receive("hook", '{"order":42}', { Authorization: header });

      expect(res.status).toBe(202);
      expect(events).toEqual([
        {
          type: "webhook:received",
          context: { source: "webhooks", id: "hook", slug: "hook", payload: { order: 42 }, initiatorUserId: "alice" },
        },
      ]);
    },
  );

  test.each([
    ["a wrong token", { Authorization: "Bearer s3cret-valuX" }],
    ["a token of another length", { Authorization: "Bearer short" }],
    ["no header", {}],
  ])("refuses %s with 401", async (_, headers) => {
    addWebhook({ authType: "bearer" });
    const { receive, events } = await loadWebhooks();
    expect((await receive("hook", "{}", headers)).status).toBe(401);
    expect(events).toEqual([]);
  });
});

describe("webhook receiver: hmac-sha256", () => {
  const body = '{"action":"push"}';

  test.each([
    ["a prefixed signature", `sha256=${sign(body)}`],
    ["a raw hex signature", sign(body)],
  ])("accepts %s in the configured header", async (_, signature) => {
    addWebhook({ authType: "hmac-sha256", headerName: "X-Hub-Signature-256" });
    const { receive, events } = await loadWebhooks();

    expect((await receive("hook", body, { "X-Hub-Signature-256": signature })).status).toBe(202);
    expect(events[0]?.context.payload).toEqual({ action: "push" });
  });

  test.each([
    ["a tampered body", `sha256=${sign('{"action":"pull"}')}`],
    ["another secret", `sha256=${sign(body, "other")}`],
    ["the signature in another header", undefined],
  ])("refuses %s with 401", async (_, signature) => {
    addWebhook({ authType: "hmac-sha256", headerName: "X-Hub-Signature-256" });
    const { receive, events } = await loadWebhooks();
    const headers: Record<string, string> = signature
      ? { "X-Hub-Signature-256": signature }
      : { Authorization: `sha256=${sign(body)}` };

    expect((await receive("hook", body, headers)).status).toBe(401);
    expect(events).toEqual([]);
  });
});

describe("webhook receiver: limits and gates", () => {
  test("refuses a payload over MAX_PAYLOAD_SIZE with 413", async () => {
    addWebhook({ authType: "bearer" });
    const { receive, events } = await loadWebhooks({ MAX_PAYLOAD_SIZE: 1024 });

    const big = JSON.stringify({ data: "x".repeat(2000) });
    expect((await receive("hook", big, { Authorization: `Bearer ${SECRET}` })).status).toBe(413);
    expect((await receive("hook", "{}", { Authorization: `Bearer ${SECRET}` })).status).toBe(202);
    expect(events).toHaveLength(1);
  });

  test('refuses authType "none" outside development mode (NODE_ENV is "test" here)', async () => {
    addWebhook({ authType: "none", secret: "" });
    const { receive, events } = await loadWebhooks();
    expect((await receive("hook", "{}")).status).toBe(403);
    expect(events).toEqual([]);
  });

  test("forwards a body that is not JSON as a string", async () => {
    addWebhook({ authType: "bearer" });
    const { receive, events } = await loadWebhooks();
    expect((await receive("hook", "plain text", { Authorization: `Bearer ${SECRET}` })).status).toBe(202);
    expect(events[0]?.context.payload).toBe("plain text");
  });
});
