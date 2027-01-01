import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import { PASSWORD_MAX_LENGTH, PERMISSIONS, ROLE_ADMIN, ROLE_USER } from "@shared/auth";
import { AuthService, UserStore } from "@src/auth";
import { hashToken } from "@src/auth/authService";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import { Elysia } from "elysia";
import pkg from "../../package.json";
import { ExtensionRouter } from "./extensionRouter";
import { authRoutes } from "./routes/auth";
import { authCheck } from "./server";

/** Builds a minimal Elysia app wiring the real authCheck hook + auth routes. */
function buildApp(auth: AuthService) {
  const extensionRouter = new ExtensionRouter();
  extensionRouter.add("GET", "/ext/demo/public/:id", () => new Response("ok"), { public: true });
  return (
    new Elysia()
      .onBeforeHandle((ctx) => authCheck(ctx as never, auth, extensionRouter))
      .use(authRoutes(() => auth))
      // A protected admin-only endpoint (matches the /api/users authorization rule).
      .get("/api/users", ({ status }) => status(200, { ok: true }))
      // A protected non-admin endpoint that matches no rule (auth only).
      .post("/api/chat", ({ status }) => status(200, { ok: true }))
      // An extension route registered public, and its protected sibling.
      .get("/ext/demo/public/:id", ({ status }) => status(200, { ok: true }))
      .post("/ext/demo/public/:id", ({ status }) => status(200, { ok: true }))
      .get("/ext/demo/private", ({ status }) => status(200, { ok: true }))
      // The connection sign-in callback (public) and its protected siblings.
      .get("/api/connection-oauth/callback", ({ status }) => status(200, { ok: true }))
      .post("/api/connection-oauth/callback", ({ status }) => status(200, { ok: true }))
      .get("/api/connection-oauth/config", ({ status }) => status(200, { ok: true }))
      // The client metadata document (public for GET).
      .get("/api/connection-oauth/client-metadata.json", ({ status }) => status(200, { ok: true }))
      .post("/api/connection-oauth/client-metadata.json", ({ status }) => status(200, { ok: true }))
  );
}

/** Seeds a user with roles + permissions using low-cost hashing. */
async function seedUser(
  auth: AuthService,
  store: UserStore,
  username: string,
  password: string,
  roleSpecs: { name: string; permissions?: readonly string[] }[],
): Promise<void> {
  const passwordHash = await auth.hashPassword(password);
  const user = store.createUser({ username, passwordHash });
  const roleIds: string[] = [];
  for (const spec of roleSpecs) {
    const role = store.getRoleByName(spec.name) ?? store.createRole(spec.name, undefined, true);
    if (spec.permissions) store.setRolePermissions(role.id, spec.permissions as never);
    roleIds.push(role.id);
  }
  store.setUserRoles(user.id, roleIds);
}

describe("web auth (authCheck + auth routes)", () => {
  let ctx: TestDb;
  let store: UserStore;
  let auth: AuthService;
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    ctx = createTestDb();
    store = new UserStore(ctx.db);
    auth = new AuthService(store, { passwordCost: { memoryCost: 256, timeCost: 1 } });
    await seedUser(auth, store, "admin", "adminpw", [{ name: ROLE_ADMIN }]);
    await seedUser(auth, store, "alice", "alicepw", [{ name: ROLE_USER, permissions: [PERMISSIONS.CHAT_WRITE] }]);
    app = buildApp(auth);
  });

  afterEach(() => {
    ctx.sqlite.close();
  });
  test.each(["/api/auth/me", "/ext/demo/private"])("a request to %s extends the login session", async (path) => {
    await seedUser(auth, store, "active", "pw", [{ name: ROLE_USER }]);
    const login = await auth.login("active", "pw");
    if (!login) throw new Error("login failed");
    const later = login.expiresAt - 1000;
    setSystemTime(later);
    try {
      const res = await app.handle(
        new Request(`http://localhost${path}`, { headers: { authorization: `Bearer ${login.token}` } }),
      );
      expect(res.status).toBe(200);
      expect(store.findSessionByTokenHash(hashToken(login.token))?.expiresAt).toBeGreaterThan(login.expiresAt);
    } finally {
      setSystemTime();
    }
  });

  /** Logs in and returns the bearer token. */
  async function login(username: string, password: string): Promise<string> {
    const res = await app.handle(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      }),
    );
    const body = (await res.json()) as { token: string };
    return body.token;
  }

  describe("login", () => {
    test("returns a token, user, and ability for valid credentials", async () => {
      const res = await app.handle(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "alice", password: "alicepw" }),
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { token: string; user: { username: string }; ability: unknown };
      expect(body.token.length).toBeGreaterThan(0);
      expect(body.user.username).toBe("alice");
      expect(body.ability).toBeDefined();
    });

    test("rejects invalid credentials with 401", async () => {
      const res = await app.handle(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "alice", password: "wrong" }),
        }),
      );
      expect(res.status).toBe(401);
    });

    test("refuses a password over the maximum length before hashing it", async () => {
      const loginCall = spyOn(auth, "login");
      const res = await app.handle(
        new Request("http://localhost/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "alice", password: "x".repeat(PASSWORD_MAX_LENGTH + 1) }),
        }),
      );
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(res.status).not.toBe(401);
      expect(loginCall).not.toHaveBeenCalled();
    });
  });

  describe("protected routes", () => {
    test("401 without a token", async () => {
      const res = await app.handle(new Request("http://localhost/api/chat", { method: "POST" }));
      expect(res.status).toBe(401);
    });

    test("401 with a bogus token", async () => {
      const res = await app.handle(
        new Request("http://localhost/api/chat", {
          method: "POST",
          headers: { Authorization: "Bearer not-a-real-token" },
        }),
      );
      expect(res.status).toBe(401);
    });

    test("200 with a valid token on a no-rule route", async () => {
      const token = await login("alice", "alicepw");
      const res = await app.handle(
        new Request("http://localhost/api/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(res.status).toBe(200);
    });

    test("403 when a user lacks the required permission", async () => {
      const token = await login("alice", "alicepw");
      const res = await app.handle(
        new Request("http://localhost/api/users", {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(res.status).toBe(403);
    });

    test("200 when an admin hits the admin-only route", async () => {
      const token = await login("admin", "adminpw");
      const res = await app.handle(
        new Request("http://localhost/api/users", {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(res.status).toBe(200);
    });
  });

  describe("me and logout", () => {
    test("me returns the authenticated user and ability", async () => {
      const token = await login("alice", "alicepw");
      const res = await app.handle(
        new Request("http://localhost/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        user: { username: string };
        ability: { isAdmin: boolean };
        version: { number: string };
      };
      expect(body.user.username).toBe("alice");
      expect(body.ability.isAdmin).toBe(false);
      expect(body.version.number).toBe(pkg.version);
    });

    test("logout invalidates the token", async () => {
      const token = await login("alice", "alicepw");
      const logoutRes = await app.handle(
        new Request("http://localhost/api/auth/logout", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(logoutRes.status).toBe(200);

      const meRes = await app.handle(
        new Request("http://localhost/api/auth/me", {
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      expect(meRes.status).toBe(401);
    });
  });

  describe("public extension routes", () => {
    test("serves a public route without a token", async () => {
      const res = await app.handle(new Request("http://localhost/ext/demo/public/abc"));
      expect(res.status).toBe(200);
    });

    test("only exempts the registered method", async () => {
      const res = await app.handle(new Request("http://localhost/ext/demo/public/abc", { method: "POST" }));
      expect(res.status).toBe(401);
    });

    test("still protects non-public extension routes", async () => {
      const res = await app.handle(new Request("http://localhost/ext/demo/private"));
      expect(res.status).toBe(401);
    });
  });

  describe("connection sign-in callback", () => {
    test("lets the provider redirect (GET) through without a token", async () => {
      const res = await app.handle(new Request("http://localhost/api/connection-oauth/callback?state=x&code=y"));
      expect(res.status).toBe(200);
    });

    test("protects every other method and sign-in route", async () => {
      const post = await app.handle(new Request("http://localhost/api/connection-oauth/callback", { method: "POST" }));
      expect(post.status).toBe(401);
      expect((await app.handle(new Request("http://localhost/api/connection-oauth/config"))).status).toBe(401);
    });

    test("serves the client metadata document (GET) without a token, and protects other methods", async () => {
      const url = "http://localhost/api/connection-oauth/client-metadata.json";
      expect((await app.handle(new Request(url))).status).toBe(200);
      expect((await app.handle(new Request(url, { method: "POST" }))).status).toBe(401);
    });
  });
});
