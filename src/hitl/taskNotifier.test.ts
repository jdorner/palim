/**
 * Tests for the personal task notifications.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BUILT_IN_ROLES, ROLE_ADMIN, ROLE_PORTAL_USER } from "@shared/auth";
import { NOTIFY_CHANNEL_OFF } from "@shared/portal";
import { UserStore } from "@src/auth";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import { createRecipientDirectory, createUserDirectory } from "./directory";
import { hitlNotifications } from "./hitlSchema";
import { createHitlService, type HitlService } from "./hitlService";
import { createTaskNotifier, type TaskNotifier } from "./taskNotifier";
import { TaskStore } from "./taskStore";
import type { CreateTaskInput, HitlChannel, HitlNotification, HitlRecipient } from "./types";

const MANAGER = { userId: "boss", roleNames: [ROLE_ADMIN], canManage: true };

describe("task notifier", () => {
  let ctx: TestDb;
  let users: UserStore;
  let store: TaskStore;
  let hitl: HitlService;
  let notifier: TaskNotifier;
  let clock: number;
  let sent: { to: string; notification: HitlNotification }[];
  /** What the channel does with the next deliveries (default: accept). */
  let respond: (recipient: HitlRecipient, signal: AbortSignal) => Promise<void>;
  let ready: boolean;

  const channel: HitlChannel = {
    label: "Test",
    isReady: () => ready,
    canReach: (recipient) => recipient.email !== null,
    async deliver(notification, recipient, signal) {
      await respond(recipient, signal);
      sent.push({ to: recipient.username, notification });
    },
  };

  function addUser(username: string, roles: string[], email: string | null = `${username}@example.com`): string {
    const user = users.createUser({ username, passwordHash: "x", ...(email ? { email } : {}) });
    users.setUserRoles(
      user.id,
      roles.map((name) => users.getRoleByName(name)!.id),
    );
    return user.id;
  }

  function createNotifier(timeZone = "Europe/Berlin"): TaskNotifier {
    const created = createTaskNotifier({
      db: ctx.db as never,
      store,
      hitl,
      directory: createRecipientDirectory(users),
      portalUrl: "https://portal.example.com",
      timeZone,
      now: () => clock,
    });
    created.registerChannel("test", channel);
    return created;
  }

  function task(overrides: Partial<CreateTaskInput> = {}) {
    return hitl.createTask({
      source: { kind: "workflow", id: "run-1", ref: {} },
      title: "Approve invoice",
      assignees: { roles: ["accounting"] },
      ...overrides,
    });
  }

  const pending = () => ctx.db.select().from(hitlNotifications).all();
  const history = (id: string): Record<string, unknown>[] =>
    store
      .listEvents(id)
      .filter((e) => e.kind.startsWith("notif"))
      .map(({ kind, data }) => ({ kind, ...data }));

  /** Waits until a condition holds. */
  async function until(condition: () => boolean): Promise<void> {
    for (let i = 0; i < 400 && !condition(); i++) await Bun.sleep(5);
    expect(condition()).toBe(true);
  }

  beforeEach(() => {
    ctx = createTestDb();
    users = new UserStore(ctx.db);
    for (const def of Object.values(BUILT_IN_ROLES)) {
      const role = users.createRole(def.name, def.description, true);
      if (def.permissions) users.setRolePermissions(role.id, def.permissions);
    }
    users.createRole("accounting");
    addUser("alice", ["accounting", ROLE_PORTAL_USER]);
    addUser("bob", ["accounting", ROLE_PORTAL_USER]);
    addUser("tom", [ROLE_PORTAL_USER]);
    clock = Date.now();
    sent = [];
    ready = true;
    respond = async () => {};
    store = new TaskStore(ctx.db as never);
    hitl = createHitlService({ store, directory: createUserDirectory(users), now: () => clock });
    notifier = createNotifier();
    notifier.start();
  });

  afterEach(async () => {
    await notifier.stop();
    hitl.stopReminders();
    ctx.sqlite.close();
  });

  test("tells every role member once, with a link and without the task's text", async () => {
    const alice = users.getUserByUsername("alice")!;
    const { id } = task({ body: "secret details", assignees: { roles: ["accounting"], users: [alice.username] } });
    await until(() => history(id).length === 1);

    expect(sent.map((s) => s.to).sort()).toEqual(["alice", "bob"]);
    expect(sent[0]!.notification).toEqual({
      reason: "created",
      title: "Approve invoice",
      priority: "normal",
      dueAt: null,
      timeZone: "Europe/Berlin",
      url: `https://portal.example.com/#/tasks/${id}`,
    });
    expect(history(id)).toEqual([{ kind: "notified", users: ["alice", "bob"] }]);
    expect(pending()).toEqual([]);
  });

  test("names the server's time zone when none is configured", async () => {
    await notifier.stop();
    notifier = createNotifier("");
    notifier.start();
    task({ dueAt: clock + 60_000 });
    await until(() => sent.length === 2);
    const { timeZone } = sent[0]!.notification;
    expect(timeZone).not.toBe("");
    expect(() => new Intl.DateTimeFormat("de", { timeZone })).not.toThrow();
  });

  test("skips tasks with notify off, accounts that turned it off, disabled accounts, and accounts that may not answer", async () => {
    task({ notify: false });
    addUser("carl", ["accounting"]);
    users.setUserDisabled(users.getUserByUsername("bob")!.id, true);
    users.setNotifyChannel(users.getUserByUsername("alice")!.id, NOTIFY_CHANNEL_OFF);
    task();
    expect(pending()).toEqual([]);
  });

  test("does nothing while no channel is set up", () => {
    ready = false;
    const { id } = task();
    expect(pending()).toEqual([]);
    expect(history(id)).toEqual([]);
  });

  test("records people no channel reaches", async () => {
    addUser("eve", [ROLE_PORTAL_USER], null);
    const { id } = task({ assignees: { users: ["eve"] } });
    await until(() => history(id).length === 1);
    expect(history(id)).toEqual([{ kind: "notify_unreachable", users: ["eve"] }]);
    expect(sent).toEqual([]);
  });

  test("a reassignment tells only the people who are new", async () => {
    const { id } = task({ assignees: { users: ["alice"] } });
    await until(() => sent.length === 1);
    hitl.reassignTask(id, MANAGER, { users: ["alice", "tom"] });
    await until(() => sent.length === 2);
    expect(sent[1]).toMatchObject({ to: "tom", notification: { reason: "reassigned" } });
  });

  test("reminds at the due time", async () => {
    task({ assignees: { users: ["alice"] }, dueAt: clock + 1000, remindAt: clock + 1000 });
    await until(() => sent.length === 1);
    clock += 1000;
    hitl.startReminders();
    await until(() => sent.length === 2);
    expect(sent[1]!.notification).toMatchObject({ reason: "due", dueAt: clock });
  });

  test("tries again after an error and gives up after the last attempt", async () => {
    let calls = 0;
    respond = async () => {
      calls++;
      throw new Error("server down");
    };
    const { id } = task({ assignees: { users: ["alice"] } });
    for (let attempts = 1; attempts <= 4; attempts++) {
      await until(() => pending()[0]?.attempts === attempts);
      expect(history(id)).toEqual([]);
      clock = pending()[0]!.nextAttemptAt;
      // A new notification wakes the notifier up at the new time.
      await notifier.stop();
      notifier = createNotifier();
      notifier.start();
    }
    await until(() => history(id).length === 1);
    expect(calls).toBe(5);
    expect(history(id)).toEqual([{ kind: "notify_failed", users: ["alice"], error: "server down" }]);
    expect(pending()).toEqual([]);
    expect(store.get(id)!.status).toBe("open");
  });

  test("a permanent error is not tried again", async () => {
    respond = async () => {
      throw Object.assign(new Error("no such user"), { permanent: true });
    };
    const { id } = task({ assignees: { users: ["alice"] } });
    await until(() => history(id).length === 1);
    expect(history(id)[0]).toMatchObject({ kind: "notify_failed", error: "no such user" });
  });

  test("one person's error does not keep the others from being told", async () => {
    respond = async (recipient) => {
      if (recipient.username === "alice") throw Object.assign(new Error("refused"), { permanent: true });
    };
    const { id } = task();
    await until(() => history(id).length === 2);
    expect(sent.map((s) => s.to)).toEqual(["bob"]);
  });

  test("stopping ends an attempt without counting it; the next start sends it", async () => {
    let entered = false;
    respond = (_recipient, signal) =>
      new Promise((_, reject) => {
        entered = true;
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    task({ assignees: { users: ["alice"] } });
    await until(() => entered);
    await notifier.stop();
    expect(pending()).toMatchObject([{ attempts: 0 }]);

    respond = async () => {};
    notifier = createNotifier();
    notifier.start();
    await until(() => sent.length === 1);
    expect(pending()).toEqual([]);
  });

  test("a task that was answered in the meantime is not announced", async () => {
    await notifier.stop();
    notifier = createNotifier();
    const { id } = task();
    expect(pending()).toHaveLength(2);
    hitl.cancelBySource("workflow", "run-1");
    notifier.start();
    await until(() => pending().length === 0);
    expect(sent).toEqual([]);
    expect(history(id)).toEqual([]);
  });

  test("uses the chosen channel, and another one when it is gone", async () => {
    const used: string[] = [];
    const other: HitlChannel = {
      label: "Other",
      isReady: () => true,
      canReach: () => true,
      deliver: async () => void used.push("other"),
    };
    const unregister = notifier.registerChannel("other", other);
    users.setNotifyChannel(users.getUserByUsername("tom")!.id, "other");
    task({ assignees: { users: ["tom"] } });
    await until(() => used.length === 1);
    expect(sent).toEqual([]);

    unregister();
    task({ assignees: { users: ["tom"] } });
    await until(() => sent.length === 1);
  });

  test("shows who was notified to managers only", async () => {
    const { id } = task();
    await until(() => history(id).length === 1);
    const alice = users.getUserByUsername("alice")!;
    const kinds = (viewer: Parameters<HitlService["getTask"]>[1]) =>
      hitl.getTask(id, viewer).history.map((e) => e.kind as string);
    expect(kinds(MANAGER)).toContain("notified");
    expect(kinds({ userId: alice.id, roleNames: ["accounting"], canManage: false })).not.toContain("notified");
  });

  test("describes the settings and sends a test, at most every 30 seconds", async () => {
    const alice = users.getUserByUsername("alice")!.id;
    expect(notifier.settingsFor(alice)).toEqual({
      channel: null,
      email: "alice@example.com",
      channels: [{ id: "test", label: "Test", reachable: true }],
    });
    expect(notifier.settingsFor("nobody")).toBeNull();
    expect(await notifier.sendTest(alice)).toEqual({ ok: true, channel: "test" });
    expect(sent[0]!.notification).toMatchObject({ reason: "test", title: null });
    expect(await notifier.sendTest(alice)).toEqual({ ok: false, reason: "tooSoon" });
    clock += 30_000;
    respond = async () => {
      throw new Error("bad login");
    };
    expect(await notifier.sendTest(alice)).toEqual({ ok: false, reason: "failed", error: "bad login" });
  });
});
