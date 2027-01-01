/**
 * Tests for the connection service: storage, secret handling in the vault,
 * ACL-checked resolution, and tests.
 */

import { describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { SecretVault } from "@src/secrets/vault";
import { createTestDb } from "@src/test/db";
import type { HostResolver } from "@src/utils/safeFetch";
import { eq } from "drizzle-orm";
import { connections } from "./schema";
import { CONNECTION_CORE_CONSUMER, ConnectionError, ConnectionService, type ConnectionWrite } from "./service";
import { ConnectionTypeRegistry, type RegisteredConnectionType } from "./typeRegistry";

const ACTOR = "user:admin";

/** An extension type with a test that reports what it received. */
const echoType: RegisteredConnectionType = {
  type: "echo",
  extensionName: "echo-ext",
  definition: {
    label: "Echo",
    capabilities: ["echo"],
    fields: Type.Object({ host: Type.String({ minLength: 1 }) }),
    authModes: {
      token: { label: "Token", fields: Type.Object({ token: Type.String({ minLength: 1, sensitive: true }) }) },
      optional: {
        label: "Optional secret",
        fields: Type.Object({ extra: Type.Optional(Type.String({ sensitive: true })) }),
      },
    },
    test: async (connection) =>
      connection.secrets.token === "good" ? { ok: true, message: "fine" } : { ok: false, message: "bad token" },
  },
};

/** Names of the tests: `*.lan` is internal, `gone.*` does not resolve, everything else is public. */
const resolveHost: HostResolver = async (hostname) => {
  if (hostname.startsWith("gone.")) throw new Error("ENOTFOUND");
  return [{ address: hostname.endsWith(".lan") ? "192.168.1.10" : "93.184.216.34", family: 4 }];
};

async function setup(options: { vault?: boolean; extensionTypes?: RegisteredConnectionType[] } = {}) {
  const db = createTestDb();
  const vault =
    options.vault === false ? undefined : await SecretVault.create({ database: db, masterKey: Buffer.alloc(32, 7) });
  const types = new ConnectionTypeRegistry(() => options.extensionTypes ?? [echoType]);
  return { db, vault, service: new ConnectionService(db, () => vault, types, { resolveHost }) };
}

const bearer: ConnectionWrite = {
  type: "http",
  authMode: "bearer",
  config: { baseUrl: "https://api.example.com" },
  secrets: { token: "s3cret" },
  consumers: ["workflow:report"],
};

/** Expects a ConnectionError with the given status. */
async function expectError(promise: Promise<unknown> | (() => unknown), status: number, text?: string) {
  try {
    await (typeof promise === "function" ? promise() : promise);
  } catch (err) {
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).status).toBe(status as never);
    if (text) expect((err as ConnectionError).message).toContain(text);
    return;
  }
  throw new Error("expected a ConnectionError");
}

describe("ConnectionService.create", () => {
  test("stores plain settings in the table and secrets in the vault", async () => {
    const { service, vault } = await setup();
    const created = await service.create("github", bearer, ACTOR);

    expect(created).toMatchObject({
      name: "github",
      type: "http",
      authMode: "bearer",
      config: { baseUrl: "https://api.example.com", allowSelfSigned: false, allowPrivateNetwork: false },
      secretsSet: ["token"],
      consumers: ["workflow:report"],
      status: "untested",
      capabilities: ["http"],
      typeAvailable: true,
    });
    expect(JSON.stringify(created)).not.toContain("s3cret");
    expect(vault!.listKeys("connection:github")).toEqual(["token"]);
  });

  test("applies schema defaults to plain settings", async () => {
    const { service } = await setup();
    const created = await service.create(
      "keyed",
      { ...bearer, authMode: "apiKey", config: { baseUrl: "https://x.example" }, secrets: { key: "k" } },
      ACTOR,
    );
    expect(created.config).toEqual({
      baseUrl: "https://x.example",
      allowSelfSigned: false,
      allowPrivateNetwork: false,
      placement: "header",
      keyName: "X-API-Key",
    });
  });

  test("rejects invalid names, taken names, unknown types and modes", async () => {
    const { service } = await setup();
    await expectError(service.create("Bad Name", bearer, ACTOR), 400, "Invalid connection name");
    await service.create("github", bearer, ACTOR);
    await expectError(service.create("github", bearer, ACTOR), 409);
    await expectError(service.create("other", { ...bearer, type: "nope" }, ACTOR), 400, "Unknown connection type");
    await expectError(service.create("other", { ...bearer, authMode: "oauth" }, ACTOR), 400, "no sign-in method");
  });

  test("rejects invalid settings, unknown and missing secrets, bad consumers", async () => {
    const { service } = await setup();
    await expectError(service.create("a", { ...bearer, config: { baseUrl: "ftp://x" } }, ACTOR), 400, "settings");
    await expectError(service.create("a", { ...bearer, config: { ...bearer.config, x: 1 } }, ACTOR), 400);
    await expectError(service.create("a", { ...bearer, secrets: {} }, ACTOR), 400, '"token" is required');
    await expectError(service.create("a", { ...bearer, secrets: { token: "" } }, ACTOR), 400, "Invalid value");
    await expectError(service.create("a", { ...bearer, secrets: { token: "t", password: "p" } }, ACTOR), 400);
    await expectError(service.create("a", { ...bearer, consumers: ["bad pattern"] }, ACTOR), 400, "consumer");
  });

  test("works without the vault for a connection without secrets, not with one", async () => {
    const { service } = await setup({ vault: false });
    const open = await service.create(
      "open",
      { type: "http", authMode: "none", config: { baseUrl: "https://x.example" }, consumers: [] },
      ACTOR,
    );
    expect(open.secretsSet).toEqual([]);
    await expectError(service.create("github", bearer, ACTOR), 503);
    expect(service.vaultAvailable()).toBe(false);
  });
});

describe("ConnectionService.update", () => {
  const echo: ConnectionWrite = {
    type: "echo",
    authMode: "token",
    config: { host: "h" },
    secrets: { token: "good" },
    consumers: ["workflow:report"],
  };

  test("keeps absent secrets and resets the status on a change", async () => {
    const { service } = await setup();
    await service.create("echo", echo, ACTOR);
    await service.test("echo");
    const updated = await service.update("echo", { ...echo, secrets: undefined }, ACTOR);
    expect(updated.secretsSet).toEqual(["token"]);
    expect(updated.status).toBe("ok"); // nothing changed
    expect((await service.resolve("echo", "workflow:report")).secrets.token).toBe("good");

    const changed = await service.update("echo", { ...echo, config: { host: "other" } }, ACTOR);
    expect(changed.status).toBe("untested");
    expect(changed.lastTestedAt).toBeNull();
  });

  test("a consumer-only change keeps the status and updates the vault ACL", async () => {
    const { service } = await setup();
    await service.create("echo", echo, ACTOR);
    await service.test("echo");
    const updated = await service.update("echo", { ...echo, secrets: undefined, consumers: ["workflow:other"] }, ACTOR);
    expect(updated.status).toBe("ok");
    await expectError(service.resolve("echo", "workflow:report"), 403);
    expect((await service.resolve("echo", "workflow:other")).secrets.token).toBe("good");
  });

  test("changing the sign-in method removes the old secrets and needs the new ones", async () => {
    const { service, vault } = await setup();
    await service.create("github", bearer, ACTOR);
    await expectError(
      service.update(
        "github",
        { ...bearer, authMode: "basic", config: { ...bearer.config, username: "u" }, secrets: {} },
        ACTOR,
      ),
      400,
      '"password" is required',
    );
    const updated = await service.update(
      "github",
      { ...bearer, authMode: "basic", config: { ...bearer.config, username: "u" }, secrets: { password: "p" } },
      ACTOR,
    );
    expect(updated.secretsSet).toEqual(["password"]);
    expect(vault!.listKeys("connection:github")).toEqual(["password"]);
  });

  test("null clears an optional secret but not a required one", async () => {
    const { service } = await setup();
    const base: ConnectionWrite = {
      type: "echo",
      authMode: "optional",
      config: { host: "h" },
      secrets: { extra: "x" },
      consumers: [],
    };
    await service.create("echo", base, ACTOR);
    expect(service.get("echo")?.secretsSet).toEqual(["extra"]);
    expect((await service.update("echo", { ...base, secrets: { extra: null } }, ACTOR)).secretsSet).toEqual([]);
    await service.update("echo", { ...base, authMode: "token", secrets: { token: "t" } }, ACTOR);
    await expectError(service.update("echo", { ...base, authMode: "token", secrets: { token: null } }, ACTOR), 400);
  });

  test("refuses a type change and an unknown connection", async () => {
    const { service } = await setup();
    await service.create("github", bearer, ACTOR);
    await expectError(service.update("github", { ...bearer, type: "echo" }, ACTOR), 400, "type");
    await expectError(service.update("missing", bearer, ACTOR), 404);
  });
});

describe("ConnectionService.allowConsumers", () => {
  test("adds the missing patterns and lets the new consumer resolve, keeping secrets and status", async () => {
    const { service } = await setup();
    await service.create("github", bearer, ACTOR);
    await service.test("github").catch(() => undefined);
    const before = service.get("github")!;
    await expectError(service.resolve("github", "workflow:daily"), 403);

    const allowed = service.allowConsumers("github", ["workflow:daily", "workflow:report"], ACTOR);

    expect(allowed.consumers).toEqual(["workflow:report", "workflow:daily"]);
    expect(allowed.secretsSet).toEqual(["token"]);
    expect(allowed.status).toBe(before.status);
    expect((await service.resolve("github", "workflow:daily")).secrets.token).toBe("s3cret");
  });

  test("changes nothing when the patterns are already granted", async () => {
    const { service } = await setup();
    await service.create("github", { ...bearer, consumers: ["workflow:*"] }, ACTOR);
    let changes = 0;
    service.onChange(() => changes++);
    expect(service.allowConsumers("github", ["workflow:daily"], ACTOR).consumers).toEqual(["workflow:*"]);
    expect(changes).toBe(0);
  });

  test("rejects an unknown connection and an invalid pattern", async () => {
    const { service } = await setup();
    await service.create("github", bearer, ACTOR);
    await expectError(() => service.allowConsumers("missing", ["workflow:daily"], ACTOR), 404);
    await expectError(() => service.allowConsumers("github", ["not a pattern"], ACTOR), 400);
    expect(service.get("github")!.consumers).toEqual(["workflow:report"]);
  });
});

describe("ConnectionService.resolve", () => {
  test("hands out the access data to allowed consumers and the core only", async () => {
    const { service } = await setup();
    await service.create("github", { ...bearer, consumers: ["workflow:*"] }, ACTOR);
    const resolved = await service.resolve("github", "workflow:daily");
    expect(resolved).toEqual({
      name: "github",
      type: "http",
      authMode: "bearer",
      config: { baseUrl: "https://api.example.com", allowSelfSigned: false, allowPrivateNetwork: false },
      secrets: { token: "s3cret" },
      http: { baseUrl: "https://api.example.com", headers: { Authorization: "Bearer s3cret" }, query: {} },
    });
    expect((await service.resolve("github", CONNECTION_CORE_CONSUMER)).secrets.token).toBe("s3cret");
    await expectError(service.resolve("github", "ext:other"), 403);
    await expectError(service.resolve("missing", "workflow:daily"), 404);
  });

  test("checks the consumers also for a connection without secrets", async () => {
    const { service } = await setup();
    await service.create(
      "open",
      { type: "http", authMode: "none", config: { baseUrl: "https://x.example" }, consumers: [] },
      ACTOR,
    );
    await expectError(service.resolve("open", "workflow:daily"), 403);
  });

  test("connection secrets are not reachable as {{secret.KEY}}", async () => {
    const { service, vault } = await setup();
    await service.create("github", { ...bearer, consumers: ["workflow:*"] }, ACTOR);
    const resolution = await vault!.resolveByKey("token", "workflow:daily");
    expect(resolution.value).toBeNull();
  });

  test("a connection whose type is gone is listed but cannot be used", async () => {
    let types: RegisteredConnectionType[] = [echoType];
    const db = createTestDb();
    const vault = await SecretVault.create({ database: db, masterKey: Buffer.alloc(32, 7) });
    const service = new ConnectionService(db, () => vault, new ConnectionTypeRegistry(() => types), { resolveHost });
    await service.create(
      "echo",
      { type: "echo", authMode: "token", config: { host: "h" }, secrets: { token: "good" }, consumers: [] },
      ACTOR,
    );
    types = [];
    expect(service.get("echo")).toMatchObject({ typeAvailable: false, capabilities: [] });
    await expectError(service.resolve("echo", CONNECTION_CORE_CONSUMER), 404, "not available");
    expect(await service.test("echo")).toEqual({ ok: false, message: 'Connection type "echo" is not available' });
  });
});

describe("ConnectionService.test and remove", () => {
  test("stores the test result as the status", async () => {
    const { service } = await setup();
    const write: ConnectionWrite = {
      type: "echo",
      authMode: "token",
      config: { host: "h" },
      secrets: { token: "good" },
      consumers: [],
    };
    await service.create("echo", write, ACTOR);
    expect(await service.test("echo")).toEqual({ ok: true, message: "fine" });
    expect(service.get("echo")).toMatchObject({ status: "ok", lastError: null });
    expect(service.get("echo")?.lastTestedAt).toBeNumber();

    await service.update("echo", { ...write, secrets: { token: "wrong" } }, ACTOR);
    expect(await service.test("echo")).toEqual({ ok: false, message: "bad token" });
    expect(service.get("echo")).toMatchObject({ status: "error", lastError: "bad token" });
  });

  test("a throwing test counts as a failure", async () => {
    const throwing: RegisteredConnectionType = {
      ...echoType,
      definition: {
        ...echoType.definition,
        test: async () => {
          throw new Error("boom");
        },
      },
    };
    const { service } = await setup({ extensionTypes: [throwing] });
    await service.create(
      "echo",
      { type: "echo", authMode: "token", config: { host: "h" }, secrets: { token: "t" }, consumers: [] },
      ACTOR,
    );
    expect(await service.test("echo")).toEqual({ ok: false, message: "boom" });
  });

  test("remove deletes the row and its secrets", async () => {
    const { service, vault } = await setup();
    await service.create("github", bearer, ACTOR);
    expect(service.remove("github", ACTOR)).toBe(true);
    expect(service.get("github")).toBeNull();
    expect(vault!.listKeys("connection:github")).toEqual([]);
    expect(service.remove("github", ACTOR)).toBe(false);
  });

  test("lists connections sorted by name", async () => {
    const { service } = await setup();
    await service.create("zeta", bearer, ACTOR);
    await service.create("alpha", bearer, ACTOR);
    expect(service.list().map((c) => c.name)).toEqual(["alpha", "zeta"]);
  });
});

describe("internal network", () => {
  const at = (baseUrl: string, extra: Record<string, unknown> = {}): ConnectionWrite => ({
    type: "http",
    authMode: "none",
    config: { baseUrl, ...extra },
    consumers: ["workflow:report"],
  });

  test("an internal address is saved only when the connection allows it", async () => {
    const { service } = await setup();
    await expectError(service.create("nas", at("http://nas.lan"), ACTOR), 400, "nas.lan (192.168.1.10)");
    await expectError(service.create("nas", at("http://127.0.0.1:80"), ACTOR), 400, "Allow internal network");
    expect(service.get("nas")).toBeNull();

    await service.create("nas", at("http://nas.lan", { allowPrivateNetwork: true }), ACTOR);
    expect((await service.resolve("nas", "workflow:report")).http?.allowPrivateNetwork).toBe(true);
    await expectError(service.update("nas", at("http://nas.lan"), ACTOR), 400, "nas.lan");
  });

  test("a public or unknown name is saved without the permission", async () => {
    const { service } = await setup();
    await service.create("pub", at("https://api.example.com"), ACTOR);
    await service.create("off", at("https://gone.example.com"), ACTOR);
    expect((await service.resolve("pub", "workflow:report")).http).not.toHaveProperty("allowPrivateNetwork");
  });

  test("the oauth2 type checks its token endpoint too", async () => {
    const { service } = await setup();
    const input: ConnectionWrite = {
      type: "oauth2",
      authMode: "clientCredentials",
      config: { baseUrl: "https://api.example.com", tokenUrl: "https://sso.lan/token", clientId: "c" },
      secrets: { clientSecret: "s" },
      consumers: [],
    };
    await expectError(service.create("sso", input, ACTOR), 400, "sso.lan");
    await service.create("sso", { ...input, config: { ...input.config, allowPrivateNetwork: true } }, ACTOR);
  });

  test("connections from before the setting get it once, by where they lead now", async () => {
    const { service, db } = await setup();
    /** Stores a connection as an older version did: without the setting. */
    const legacy = async (name: string, baseUrl: string) => {
      await service.create(name, at("https://api.example.com"), ACTOR);
      db.update(connections)
        .set({ config: JSON.stringify({ baseUrl, allowSelfSigned: false }) })
        .where(eq(connections.name, name))
        .run();
    };
    await legacy("nas", "http://nas.lan");
    await legacy("pub", "https://api.example.com");
    await legacy("off", "http://gone.lan");
    await legacy("lazy", "http://lazy.lan");

    // Used before the boot step: decided on first use.
    expect((await service.resolve("lazy", "workflow:report")).http?.allowPrivateNetwork).toBe(true);

    await service.decideAllNetworkAccess();
    const allowed = (name: string) => service.get(name)?.config.allowPrivateNetwork;
    expect(["nas", "pub", "off", "lazy"].map(allowed)).toEqual([true, false, false, true]);

    // A public name that turns internal later is not let in by another run.
    db.update(connections)
      .set({ config: JSON.stringify({ baseUrl: "http://moved.lan", allowPrivateNetwork: false }) })
      .where(eq(connections.name, "pub"))
      .run();
    await service.decideAllNetworkAccess();
    expect(allowed("pub")).toBe(false);
  });
});
