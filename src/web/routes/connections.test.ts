/**
 * Tests for the connection routes: CRUD, types, test, and error mapping.
 * Authorization is covered by `authorize.ts` and its coverage test.
 */

import { describe, expect, test } from "bun:test";
import { ConnectionService } from "@src/connections/service";
import { ConnectionTypeRegistry } from "@src/connections/typeRegistry";
import { SecretVault } from "@src/secrets/vault";
import { createTestDb } from "@src/test/db";
import { Elysia } from "elysia";
import { connectionRoutes, extensionUsagesOf, type NamedUsageProvider } from "./connections";

async function createApp(providers: NamedUsageProvider[] = []) {
  const db = createTestDb();
  const vault = await SecretVault.create({ database: db, masterKey: Buffer.alloc(32, 3) });
  const service = new ConnectionService(db, () => vault, new ConnectionTypeRegistry(), {
    // No real name lookups.
    resolveHost: async () => [],
  });
  return new Elysia().use(
    connectionRoutes(
      () => service,
      () => undefined,
      () => providers,
    ),
  );
}

type App = Awaited<ReturnType<typeof createApp>>;

/** Reads a JSON response body for assertions. */
const json = (res: Response): Promise<any> => res.json();

function call(app: App, method: string, path: string, body?: unknown) {
  return app.handle(
    new Request(`http://localhost${path}`, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
}

const github = {
  name: "github",
  type: "http",
  authMode: "bearer",
  config: { baseUrl: "https://api.example.com" },
  secrets: { token: "s3cret" },
  consumers: ["workflow:*"],
};

describe("connection routes", () => {
  test("lists the connection types", async () => {
    const res = await call(await createApp(), "GET", "/api/connection-types");
    expect(res.status).toBe(200);
    const { types } = await json(res);
    expect(types[0]).toMatchObject({ type: "http", testable: true, extensionName: null });
  });

  test("creates, reads, lists, updates, and deletes a connection without leaking secrets", async () => {
    const app = await createApp();
    const created = await call(app, "POST", "/api/connections", github);
    expect(created.status).toBe(201);
    const createdText = await created.text();
    expect(createdText).not.toContain("s3cret");
    expect(JSON.parse(createdText)).toMatchObject({ name: "github", secretsSet: ["token"] });

    expect((await call(app, "POST", "/api/connections", github)).status).toBe(409);

    const list = await json(await call(app, "GET", "/api/connections"));
    expect(list).toMatchObject({ vaultAvailable: true, connections: [{ name: "github" }] });

    const one = await call(app, "GET", "/api/connections/github");
    expect((await json(one)).config).toEqual({
      baseUrl: "https://api.example.com",
      allowPrivateNetwork: false,
      allowSelfSigned: false,
    });

    const { name: _name, secrets: _secrets, ...update } = github;
    const updated = await call(app, "PUT", "/api/connections/github", { ...update, description: "GitHub API" });
    expect(updated.status).toBe(200);
    expect(await json(updated)).toMatchObject({ description: "GitHub API", secretsSet: ["token"] });

    const usage = await call(app, "GET", "/api/connections/github/usage");
    expect(usage.status).toBe(200);
    expect(Array.isArray((await json(usage)).usages)).toBe(true);

    expect((await call(app, "DELETE", "/api/connections/github?confirm=true")).status).toBe(200);
    expect((await call(app, "GET", "/api/connections/github")).status).toBe(404);
  });

  test("allows more consumers without touching the rest", async () => {
    const app = await createApp();
    await call(app, "POST", "/api/connections", { ...github, consumers: ["workflow:report"] });
    const res = await call(app, "POST", "/api/connections/github/consumers", { patterns: ["workflow:daily"] });
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ consumers: ["workflow:report", "workflow:daily"], secretsSet: ["token"] });
    expect((await call(app, "POST", "/api/connections/github/consumers", { patterns: [] })).status).toBe(422);
    expect((await call(app, "POST", "/api/connections/missing/consumers", { patterns: ["agent"] })).status).toBe(404);
  });

  test("maps service errors to their status", async () => {
    const app = await createApp();
    const bad = await call(app, "POST", "/api/connections", { ...github, type: "nope" });
    expect(bad.status).toBe(400);
    expect((await json(bad)).error).toContain("Unknown connection type");
    expect((await call(app, "PUT", "/api/connections/missing", { ...github, name: undefined })).status).toBe(404);
    expect((await call(app, "DELETE", "/api/connections/missing")).status).toBe(404);
    expect((await call(app, "POST", "/api/connections/missing/test")).status).toBe(404);
    expect((await call(app, "GET", "/api/connections/missing/usage")).status).toBe(404);
  });

  test("the test route stores and returns the result", async () => {
    const app = await createApp();
    await call(app, "POST", "/api/connections", {
      ...github,
      authMode: "none",
      secrets: undefined,
      config: { baseUrl: "http://127.0.0.1:1", allowPrivateNetwork: true },
    });
    // A refused connection fails without throwing.
    const res = await call(app, "POST", "/api/connections/github/test");
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.result.ok).toBe(false);
    expect(body.connection).toMatchObject({ status: "error" });
  });

  test("answers 503 without a connection service", async () => {
    const app = new Elysia().use(connectionRoutes(() => undefined));
    expect((await call(app as never, "GET", "/api/connections")).status).toBe(503);
  });
});

describe("connection usage of extensions", () => {
  const mcp: NamedUsageProvider = {
    extensionName: "mcp",
    provider: (name) => (name === "github" ? [{ label: "gh", route: "/mcp" }] : []),
  };

  test("lists what extensions report and asks before deleting a used connection", async () => {
    const app = await createApp([mcp]);
    await call(app, "POST", "/api/connections", github);

    const usage = await json(await call(app, "GET", "/api/connections/github/usage"));
    expect(usage.extensionUsages).toEqual([{ extension: "mcp", label: "gh", route: "/mcp" }]);

    const refused = await call(app, "DELETE", "/api/connections/github");
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ requiresConfirmation: true, extensionUsages: [{ label: "gh" }] });
    expect((await call(app, "DELETE", "/api/connections/github?confirm=true")).status).toBe(200);
  });

  test("deletes an unused connection without asking", async () => {
    const app = await createApp([{ extensionName: "mcp", provider: () => [] }]);
    await call(app, "POST", "/api/connections", github);
    expect((await call(app, "DELETE", "/api/connections/github")).status).toBe(200);
  });

  test("skips failing providers, items without a label, and routes that are not app paths", async () => {
    const usages = await extensionUsagesOf("github", [
      {
        extensionName: "broken",
        provider: () => {
          throw new Error("boom");
        },
      },
      { extensionName: "async", provider: async () => [{ label: "a" }] },
      {
        extensionName: "odd",
        provider: () => [{ label: "" }, { label: "b", route: "https://evil.example" }, { label: "c", route: "//x" }],
      },
    ]);
    expect(usages).toEqual([
      { extension: "async", label: "a" },
      { extension: "odd", label: "b" },
      { extension: "odd", label: "c" },
    ]);
  });
});
