/**
 * Tests for the MCP extension's server routes: bulk import (transport
 * detection, name and url rules, skips and errors, skill generation), adding
 * stdio and http/sse servers (url checks),
 * listing and reading without transport secrets, updating with redacted
 * values, and deleting.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HostResolver } from "@ext/sdk";
import type { ExtensionContext } from "@ext/types";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import { parseSkillMd } from "@src/skills/frontmatter";
import type { McpClientManager } from "./clientManager";
import {
  decideNetworkAccess,
  deleteServer,
  getAllServers,
  getServer,
  insertServer,
  restoreRedacted,
  updateServer,
} from "./config";
import { registerRoutes } from "./routes";
import { removeOrphanSkills } from "./skillGenerator";
import type { McpServerDefinition, McpToolDefinition } from "./types";

type Handler = (reqCtx: unknown) => Promise<Response>;

let testDb: TestDb;
let dataDir: string;

beforeEach(async () => {
  testDb = createTestDb();
  dataDir = await mkdtemp(join(tmpdir(), "palim-mcp-routes-"));
});

afterEach(async () => {
  testDb.sqlite.close();
  await rm(dataDir, { recursive: true, force: true });
});

/** Names of the tests: `*.lan` is internal, everything else is public. */
const resolveHost: HostResolver = async (hostname) => [
  { address: hostname.endsWith(".lan") ? "192.168.1.10" : "93.184.216.34", family: 4 },
];

/**
 * Registers the MCP routes against a fake context. `tools` answers each
 * server's tool list; a function lets a test fail it.
 */
function loadRoutes(tools: (server: McpServerDefinition) => McpToolDefinition[] = () => SAMPLE_TOOLS) {
  const routes = new Map<string, Handler>();
  const disconnected: string[] = [];
  let rescans = 0;
  const ctx = {
    db: testDb.db,
    log: { info() {}, warn() {}, error() {}, debug() {} },
    paths: { data: dataDir },
    skills: {
      rescan: async () => {
        rescans++;
      },
    },
    routes: { register: (method: string, path: string, handler: Handler) => routes.set(`${method} ${path}`, handler) },
    connections: {
      get: (name: string) =>
        ({
          remote: { name: "remote", typeAvailable: true, capabilities: ["http"], consumers: ["ext:mcp"] },
          closed: { name: "closed", typeAvailable: true, capabilities: ["http"], consumers: ["workflow:*"] },
        })[name] ?? null,
    },
  } as unknown as ExtensionContext;
  const clientManager = {
    listTools: async (server: McpServerDefinition) => tools(server),
    disconnect: async (name: string) => {
      disconnected.push(name);
    },
  } as unknown as McpClientManager;
  registerRoutes(ctx, clientManager, resolveHost);

  /** Calls a registered route with a JSON body and path params. */
  async function call(method: string, path: string, body?: unknown, params: Record<string, string> = {}) {
    const res = await routes.get(`${method} ${path}`)!({
      params,
      request: new Request("http://localhost/ext/mcp", {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
      }),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  return { call, disconnected, rescans: () => rescans };
}

const SAMPLE_TOOLS: McpToolDefinition[] = [{ name: "search", description: "Searches.", inputSchema: {} }];

/** Reads the generated SKILL.md of a server, or null when there is none. */
async function skillOf(name: string): Promise<ReturnType<typeof parseSkillMd> | null> {
  const file = Bun.file(join(dataDir, "extensions", "mcp-skills", "skills", `mcp-${name}`, "SKILL.md"));
  return (await file.exists()) ? parseSkillMd(await file.text()) : null;
}

describe("POST /import", () => {
  test("detects stdio, streamable-http and sse servers and generates their skills", async () => {
    const { call, rescans } = loadRoutes();

    const res = await call("POST", "/import", {
      mcpServers: {
        local: { command: "npx", args: ["-y", "server"], env: { API_KEY: "k" } },
        remote: { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer t" } },
        legacy: { url: "https://mcp.example.com/sse", type: "sse" },
      },
    });

    expect(res.status).toBe(200);
    expect(res.body.imported).toBe(3);
    expect(getServer(testDb.db as never, "local")).toMatchObject({
      type: "stdio",
      config: { command: "npx", args: ["-y", "server"], env: { API_KEY: "k" } },
    });
    expect(getServer(testDb.db as never, "remote")).toMatchObject({
      type: "streamable-http",
      config: { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer t" } },
    });
    expect(getServer(testDb.db as never, "legacy")?.type).toBe("sse");
    for (const name of ["local", "remote", "legacy"]) {
      expect((await skillOf(name))?.frontmatter.name).toBe(`mcp-${name}`);
    }
    // One rescan for the whole import.
    expect(rescans()).toBe(1);
  });

  test.each([
    ["servers", (servers: unknown) => ({ servers })],
    ["a bare object", (servers: unknown) => servers],
  ])("also accepts %s", async (_, wrap) => {
    const { call } = loadRoutes();
    const res = await call("POST", "/import", wrap({ one: { command: "run-it" } }));
    expect(res.body.imported).toBe(1);
  });

  test("reports an entry whose url is not an absolute http(s) URL", async () => {
    const { call } = loadRoutes();

    const res = await call("POST", "/import", {
      mcpServers: { relative: { url: "/mcp" }, ftp: { url: "ftp://x", type: "sse" }, ok: { url: "https://x" } },
    });

    expect(res.body.imported).toBe(1);
    expect(res.body.results).toEqual([
      { name: "relative", status: "error", reason: "url must be an absolute http or https URL" },
      { name: "ftp", status: "error", reason: "url must be an absolute http or https URL" },
      { name: "ok", status: "created" },
    ]);
  });

  test("reports invalid names, existing servers and unknown transports per entry", async () => {
    const { call } = loadRoutes();
    await call("POST", "/import", { mcpServers: { taken: { command: "a" } } });

    const res = await call("POST", "/import", {
      mcpServers: { Bad_Name: { command: "a" }, taken: { command: "b" }, nothing: { foo: 1 }, fine: { command: "c" } },
    });

    expect(res.body.imported).toBe(1);
    expect(res.body.results).toEqual([
      { name: "Bad_Name", status: "error", reason: "Invalid name format (must be lowercase alphanumeric + hyphens)" },
      { name: "taken", status: "skipped", reason: "Already exists" },
      { name: "nothing", status: "error", reason: "Cannot determine transport type (need 'command' or 'url')" },
      { name: "fine", status: "created" },
    ]);
    expect(getServer(testDb.db as never, "taken")?.config).toMatchObject({ command: "a" });
  });

  test("keeps a server whose tool list fails, reports the error and generates no skill", async () => {
    const { call } = loadRoutes(() => {
      throw new Error("connection refused");
    });

    const res = await call("POST", "/import", { mcpServers: { down: { url: "https://down.example.com" } } });

    expect(res.body.imported).toBe(1);
    expect(res.body.results).toEqual([{ name: "down", status: "created", syncError: "connection refused" }]);
    expect(getServer(testDb.db as never, "down")?.lastError).toBe("connection refused");
    expect(await skillOf("down")).toBeNull();
  });

  test("refuses an array with 400", async () => {
    const { call } = loadRoutes();
    expect((await call("POST", "/import", [{ command: "a" }])).status).toBe(400);
  });
});

describe("server routes", () => {
  test("POST /servers validates, refuses duplicates and generates the skill", async () => {
    const { call } = loadRoutes();
    const server = { name: "files", type: "stdio", config: { command: "serve-files" } };

    expect((await call("POST", "servers", { ...server, name: "Not Valid" })).status).toBe(400);
    expect((await call("POST", "servers", server)).status).toBe(201);
    expect((await call("POST", "servers", server)).status).toBe(409);
    expect((await skillOf("files"))?.frontmatter.description).toBe("MCP bridge: files (search)");
  });

  test("POST /servers adds streamable-http and sse servers", async () => {
    const { call } = loadRoutes();

    const http = await call("POST", "servers", {
      name: "remote",
      type: "streamable-http",
      config: { url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer secret" } },
    });
    const sse = await call("POST", "servers", {
      name: "events",
      type: "sse",
      config: { url: "http://localhost:8931/sse", allowPrivateNetwork: true },
    });

    expect(http.status).toBe(201);
    expect(http.body.config).toEqual({
      url: "https://mcp.example.com/mcp",
      headers: { Authorization: "***" },
      allowPrivateNetwork: false,
    });
    expect(sse.status).toBe(201);
    expect(getServer(testDb.db as never, "events")?.config).toEqual({
      url: "http://localhost:8931/sse",
      allowPrivateNetwork: true,
    });
  });

  test("POST /servers refuses a url that is not an absolute http(s) URL", async () => {
    const { call } = loadRoutes();

    for (const url of ["mcp.example.com", "ftp://mcp.example.com", "file:///etc/passwd", "http://"]) {
      const res = await call("POST", "servers", { name: "remote", type: "streamable-http", config: { url } });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe("Validation failed: /config/url: url must be an absolute http or https URL");
      expect(res.body.details).toEqual([{ path: "/config/url", message: expect.stringContaining("http") }]);
    }
    expect(getServer(testDb.db as never, "remote")).toBeNull();
  });

  test("POST /servers takes a connection instead of a url and checks it", async () => {
    const { call } = loadRoutes();

    const viaConnection = await call("POST", "servers", {
      name: "oauth",
      type: "streamable-http",
      config: { connection: "remote" },
    });
    expect(viaConnection.status).toBe(201);
    expect(getServer(testDb.db as never, "oauth")?.config).toEqual({ connection: "remote" });

    const neither = await call("POST", "servers", { name: "none", type: "sse", config: {} });
    expect(neither.status).toBe(400);
    expect(neither.body.error).toBe(
      "Validation failed: /config/url: an http or sse server needs a url or a connection",
    );

    const missing = await call("POST", "servers", { name: "gone", type: "sse", config: { connection: "gone" } });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain('Connection "gone" does not exist');

    const refused = await call("POST", "servers", {
      name: "closed",
      type: "streamable-http",
      config: { connection: "closed" },
    });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('does not allow "ext:mcp"');

    const stdio = await call("POST", "servers", { name: "cmd", type: "stdio", config: { connection: "remote" } });
    expect(stdio.status).toBe(400);
    expect(stdio.body.error).toBe("Validation failed: /config/command: a stdio server needs a command");
  });

  test("PUT /servers/:name updates an http server, keeps *** headers and refuses a bad url", async () => {
    const { call, disconnected } = loadRoutes();
    await call("POST", "servers", {
      name: "remote",
      type: "streamable-http",
      config: { url: "https://a.example.com", headers: { Authorization: "Bearer secret" } },
    });

    const moved = await call(
      "PUT",
      "servers/:name",
      { config: { url: "https://b.example.com", headers: { Authorization: "***" } } },
      { name: "remote" },
    );
    const bad = await call("PUT", "servers/:name", { config: { url: "not a url" } }, { name: "remote" });

    expect(moved.status).toBe(200);
    expect(JSON.stringify(moved.body)).not.toContain("secret");
    expect(disconnected).toEqual(["remote"]);
    expect(bad.status).toBe(400);
    expect(getServer(testDb.db as never, "remote")?.config).toEqual({
      url: "https://b.example.com",
      headers: { Authorization: "Bearer secret" },
      allowPrivateNetwork: false,
    });
  });

  test("GET /servers lists servers without their transport config (env, headers)", async () => {
    const { call } = loadRoutes();
    await call("POST", "/import", {
      mcpServers: { remote: { url: "https://mcp.example.com", headers: { Authorization: "Bearer secret" } } },
    });

    const res = await call("GET", "servers");

    expect(res.body.servers).toEqual([expect.objectContaining({ name: "remote", type: "streamable-http" })]);
    expect(JSON.stringify(res.body)).not.toContain("secret");
  });

  test("GET /servers/:name redacts env and header values but keeps their keys", async () => {
    const { call } = loadRoutes();
    await call("POST", "/import", {
      mcpServers: {
        local: { command: "npx", env: { API_KEY: "env-secret" } },
        remote: { url: "https://mcp.example.com", headers: { Authorization: "Bearer header-secret" } },
      },
    });

    const local = await call("GET", "servers/:name", undefined, { name: "local" });
    const remote = await call("GET", "servers/:name", undefined, { name: "remote" });

    expect(local.body.config).toEqual({ command: "npx", args: [], env: { API_KEY: "***" } });
    expect(remote.body.config).toEqual({
      url: "https://mcp.example.com",
      headers: { Authorization: "***" },
      allowPrivateNetwork: false,
    });
  });

  test("POST and PUT /servers responses redact env and header values", async () => {
    const { call } = loadRoutes();
    const created = await call("POST", "servers", {
      name: "files",
      type: "stdio",
      config: { command: "serve-files", env: { TOKEN: "env-secret" } },
    });
    const updated = await call(
      "PUT",
      "servers/:name",
      { config: { command: "serve-files", env: { TOKEN: "new-secret" } } },
      { name: "files" },
    );

    expect(JSON.stringify(created.body)).not.toContain("secret");
    expect(JSON.stringify(updated.body)).not.toContain("secret");
    expect(getServer(testDb.db as never, "files")?.config).toMatchObject({ env: { TOKEN: "new-secret" } });
  });

  test("PUT /servers/:name keeps stored values sent back as *** and saves changed ones", async () => {
    const { call, disconnected } = loadRoutes();
    await call("POST", "/import", {
      mcpServers: { local: { command: "npx", env: { API_KEY: "old", TEAM: "a" } } },
    });
    const { body } = await call("GET", "servers/:name", undefined, { name: "local" });
    const config = body.config as { command: string; env: Record<string, string> };

    // Unchanged save: nothing changes, so the connection is kept
    expect((await call("PUT", "servers/:name", { config }, { name: "local" })).status).toBe(200);
    expect(getServer(testDb.db as never, "local")?.config).toEqual({
      command: "npx",
      args: [],
      env: { API_KEY: "old", TEAM: "a" },
    });
    expect(disconnected).toEqual([]);

    // One value changed, one new key sent as *** (no stored value to keep)
    const changed = { ...config, env: { ...config.env, TEAM: "b", NEW: "***" } };
    expect((await call("PUT", "servers/:name", { config: changed }, { name: "local" })).status).toBe(200);
    expect(getServer(testDb.db as never, "local")?.config).toEqual({
      command: "npx",
      args: [],
      env: { API_KEY: "old", TEAM: "b", NEW: "***" },
    });
    expect(disconnected).toEqual(["local"]);
  });

  test("PUT /servers/:name syncs only when the server is enabled again or its transport changes", async () => {
    const synced: string[] = [];
    const { call, rescans } = loadRoutes((server) => {
      synced.push(server.name);
      return SAMPLE_TOOLS;
    });
    const put = (body: unknown) => call("PUT", "servers/:name", body, { name: "one" });
    await call("POST", "servers", { name: "one", type: "stdio", config: { command: "a" } });
    expect([synced.length, rescans()]).toEqual([1, 1]);

    await put({ config: { command: "a" } });
    expect([synced.length, rescans()]).toEqual([1, 1]);
    await put({ config: { command: "b" } });
    expect([synced.length, rescans()]).toEqual([2, 2]);

    // Disabled: the skill goes, and a new transport waits for the server to be enabled.
    await put({ enabled: false });
    expect(await skillOf("one")).toBeNull();
    await put({ config: { command: "c" } });
    expect([synced.length, rescans()]).toEqual([2, 3]);
    await put({ enabled: true });
    expect([synced.length, rescans()]).toEqual([3, 4]);
    expect(await skillOf("one")).not.toBeNull();
  });

  test("a disabled server is not synced or called, and its skill stays gone", async () => {
    const synced: string[] = [];
    const { call } = loadRoutes((server) => {
      synced.push(server.name);
      return SAMPLE_TOOLS;
    });
    const params = { name: "off" };
    await call("POST", "servers", { name: "off", type: "stdio", config: { command: "a" } });
    await call("PUT", "servers/:name", { enabled: false }, params);

    for (const [method, path, body] of [
      ["POST", "servers/:name/sync"],
      ["GET", "servers/:name/tools"],
      ["POST", "servers/:name/call", { toolName: "t", arguments: {} }],
    ] as const) {
      expect(await call(method, path, body, params)).toEqual({
        status: 409,
        body: { error: 'MCP server "off" is disabled' },
      });
    }
    expect(synced).toEqual(["off"]);
    expect(await skillOf("off")).toBeNull();
  });

  test("a server disabled while its tools are read gets no skill", async () => {
    const { call } = loadRoutes((server) => {
      updateServer(testDb.db as never, server.name, { enabled: false });
      return SAMPLE_TOOLS;
    });
    await call("POST", "servers", { name: "late", type: "stdio", config: { command: "a" } });
    expect(await skillOf("late")).toBeNull();
  });

  test("removeOrphanSkills drops skills of disabled and deleted servers, and enabling brings one back", async () => {
    const { call } = loadRoutes();
    for (const name of ["on", "off", "gone"]) {
      await call("POST", "servers", { name, type: "stdio", config: { command: "a" } });
    }
    const db = testDb.db as never;
    // Left behind: switched off or deleted without the route that removes the skill.
    updateServer(db, "off", { enabled: false });
    deleteServer(db, "gone");

    await removeOrphanSkills(dataDir, getAllServers(db));
    expect(await skillOf("on")).not.toBeNull();
    expect(await skillOf("off")).toBeNull();
    expect(await skillOf("gone")).toBeNull();

    // The tools did not change since the last sync; the missing file counts.
    await call("PUT", "servers/:name", { enabled: true }, { name: "off" });
    expect(await skillOf("off")).not.toBeNull();
  });

  test("a failed sync does not fail POST and POST sync, which report it", async () => {
    const { call } = loadRoutes(() => {
      throw new Error("connection refused");
    });
    const created = await call("POST", "servers", { name: "down", type: "stdio", config: { command: "a" } });
    expect(created).toMatchObject({ status: 201, body: { name: "down", lastError: "connection refused" } });
    const synced = await call("POST", "servers/:name/sync", undefined, { name: "down" });
    expect(synced).toMatchObject({ status: 200, body: { changed: false, lastError: "connection refused" } });
  });

  test("an unknown server is a 404 on every route", async () => {
    const { call } = loadRoutes();
    const params = { name: "nope" };
    for (const [method, path, body] of [
      ["GET", "servers/:name"],
      ["PUT", "servers/:name", {}],
      ["DELETE", "servers/:name"],
      ["GET", "servers/:name/tools"],
      ["POST", "servers/:name/call", { toolName: "t", arguments: {} }],
      ["POST", "servers/:name/sync"],
    ] as const) {
      expect(await call(method, path, body, params)).toEqual({ status: 404, body: { error: "Server not found" } });
    }
  });

  test("DELETE /servers/:name removes the server and its skill and disconnects it", async () => {
    const { call, disconnected } = loadRoutes();
    await call("POST", "/import", { mcpServers: { gone: { command: "a" } } });

    expect((await call("DELETE", "servers/:name", undefined, { name: "gone" })).status).toBe(200);

    expect(getServer(testDb.db as never, "gone")).toBeNull();
    expect(await skillOf("gone")).toBeNull();
    expect(disconnected).toEqual(["gone"]);
    expect((await call("DELETE", "servers/:name", undefined, { name: "gone" })).status).toBe(404);
  });
});

describe("restoreRedacted", () => {
  test("restores *** header values only for keys the stored config has", () => {
    const stored = { url: "https://a", headers: { Authorization: "Bearer t" } };
    expect(restoreRedacted({ url: "https://b", headers: { Authorization: "***", "X-New": "***" } }, stored)).toEqual({
      url: "https://b",
      headers: { Authorization: "Bearer t", "X-New": "***" },
    });
  });

  test("does not move values between env and headers", () => {
    const stored = { command: "npx", env: { Authorization: "secret" } };
    expect(restoreRedacted({ url: "https://b", headers: { Authorization: "***" } }, stored)).toEqual({
      url: "https://b",
      headers: { Authorization: "***" },
    });
  });
});

describe("internal network", () => {
  test("an internal address is saved only when the server allows it", async () => {
    const { call } = loadRoutes();
    const add = (config: unknown) => call("POST", "servers", { name: "nas", type: "streamable-http", config });

    const refused = await add({ url: "http://nas.lan/mcp" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("nas.lan (192.168.1.10) is in the internal network");
    expect(getServer(testDb.db as never, "nas")).toBeNull();

    expect((await add({ url: "http://nas.lan/mcp", allowPrivateNetwork: true })).status).toBe(201);
    const off = await call("PUT", "servers/:name", { config: { url: "http://nas.lan/mcp" } }, { name: "nas" });
    expect(off.status).toBe(400);
  });

  test("an import keeps an internal server, allowed only by its own field", async () => {
    const { call } = loadRoutes();
    const res = await call("POST", "/import", {
      mcpServers: {
        open: { url: "http://nas.lan/mcp", allowPrivateNetwork: true },
        closed: { url: "http://nas.lan/mcp" },
        local: { command: "run-it" },
      },
    });
    expect(res.body.imported).toBe(3);
    const config = (name: string) => getServer(testDb.db as never, name)?.config;
    expect(config("open")).toMatchObject({ allowPrivateNetwork: true });
    expect(config("closed")).toMatchObject({ allowPrivateNetwork: false });
    expect(config("local")).not.toHaveProperty("allowPrivateNetwork");
  });

  test("servers from before the setting get it once, by where they lead now", async () => {
    const db = testDb.db as never;
    insertServer(db, "nas", "streamable-http", { url: "http://nas.lan/mcp" });
    insertServer(db, "pub", "sse", { url: "https://mcp.example.com/sse" });
    insertServer(db, "via", "streamable-http", { connection: "remote" });
    insertServer(db, "off", "streamable-http", { url: "http://nas.lan/mcp", allowPrivateNetwork: false });
    const warnings: unknown[] = [];
    const log = { info() {}, warn: (message: unknown) => warnings.push(message) } as never;

    await decideNetworkAccess(db, log, resolveHost);

    const allowed = (name: string) => (getServer(db, name)!.config as Record<string, unknown>).allowPrivateNetwork;
    expect(["nas", "pub", "via", "off"].map(allowed)).toEqual([true, false, undefined, false]);
    expect(warnings).toEqual([]);

    insertServer(db, "gone", "sse", { url: "http://gone.lan/sse" });
    await decideNetworkAccess(db, log, async () => {
      throw new Error("ENOTFOUND");
    });
    expect(allowed("gone")).toBe(false);
    expect(warnings).toHaveLength(1);
  });
});
