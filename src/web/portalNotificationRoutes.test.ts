/**
 * Tests for the portal notification settings routes.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BUILT_IN_ROLES, PERMISSIONS, ROLE_ADMIN, ROLE_PORTAL_USER } from "@shared/auth";
import type { PortalNotificationSettings } from "@shared/portal";
import { AuthService, UserStore } from "@src/auth";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import {
  createHitlService,
  createRecipientDirectory,
  createTaskNotifier,
  createUserDirectory,
  type TaskNotifier,
  TaskStore,
} from "@src/hitl";
import { Elysia } from "elysia";
import { portalNotificationRoutes } from "./routes/portal/notifications";
import { authCheck } from "./server";

describe("portal notification settings", () => {
  let ctx: TestDb;
  let users: UserStore;
  let auth: AuthService;
  let notifier: TaskNotifier;
  let fail: boolean;

  beforeEach(async () => {
    ctx = createTestDb();
    users = new UserStore(ctx.db);
    auth = new AuthService(users, { passwordCost: { memoryCost: 256, timeCost: 1 } });
    for (const def of Object.values(BUILT_IN_ROLES)) {
      const role = users.createRole(def.name, def.description, true);
      if (def.permissions) users.setRolePermissions(role.id, def.permissions);
    }
    users.setRolePermissions(users.createRole("uploaders").id, [PERMISSIONS.PORTAL_START]);
    for (const [username, role] of [
      ["root", ROLE_ADMIN],
      ["pat", ROLE_PORTAL_USER],
      ["ulla", "uploaders"],
    ] as const) {
      const user = users.createUser({
        username,
        passwordHash: await auth.hashPassword("pw"),
        email: `${username}@example.com`,
        kind: role === ROLE_ADMIN ? "operator" : "portal",
      });
      users.setUserRoles(user.id, [users.getRoleByName(role)!.id]);
    }
    const store = new TaskStore(ctx.db as never);
    notifier = createTaskNotifier({
      db: ctx.db as never,
      store,
      hitl: createHitlService({ store, directory: createUserDirectory(users) }),
      directory: createRecipientDirectory(users),
      portalUrl: "",
      timeZone: "Europe/Berlin",
    });
    fail = false;
    notifier.registerChannel("email", {
      label: "E-Mail",
      isReady: () => true,
      canReach: (r) => r.email !== null,
      deliver: async () => {
        if (fail) throw new Error("smtp.internal refused");
      },
    });
  });

  afterEach(async () => {
    await notifier.stop();
    ctx.sqlite.close();
  });

  async function call(username: string, method: string, path = "", body?: unknown): Promise<Response> {
    const app = new Elysia()
      .onBeforeHandle((c) => authCheck(c as never, auth))
      .use(portalNotificationRoutes({ getNotifier: () => notifier, getUserStore: () => users }));
    const token = (await auth.login(username, "pw"))!.token;
    return app.handle(
      new Request(`http://localhost/api/portal/notifications${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );
  }

  test("a portal account reads and changes its own channel", async () => {
    const settings = (await (await call("pat", "GET")).json()) as PortalNotificationSettings;
    expect(settings).toEqual({
      channel: null,
      email: "pat@example.com",
      channels: [{ id: "email", label: "E-Mail", reachable: true }],
    });
    for (const channel of ["off", "email", null]) {
      const res = await call("pat", "PUT", "", { channel });
      expect(res.status).toBe(200);
      expect(((await res.json()) as PortalNotificationSettings).channel).toBe(channel);
    }
    expect((await call("pat", "PUT", "", { channel: "pigeon" })).status).toBe(400);
  });

  test("needs hitl:respond", async () => {
    expect((await call("ulla", "GET")).status).toBe(403);
    expect((await call("ulla", "POST", "/test")).status).toBe(403);
  });

  test("a failed test shows the reason to managers only", async () => {
    expect((await call("pat", "POST", "/test")).status).toBe(200);
    expect((await call("pat", "POST", "/test")).status).toBe(429);
    fail = true;
    const asAdmin = await call("root", "POST", "/test");
    expect(asAdmin.status).toBe(502);
    expect(await asAdmin.text()).toContain("smtp.internal");
  });

  test("a test without a channel is refused", async () => {
    users.setNotifyChannel(users.getUserByUsername("pat")!.id, "off");
    expect((await call("pat", "POST", "/test")).status).toBe(409);
  });

  test("hides the reason of a failed test from portal accounts", async () => {
    fail = true;
    const res = await call("pat", "POST", "/test");
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("smtp.internal");
  });
});
