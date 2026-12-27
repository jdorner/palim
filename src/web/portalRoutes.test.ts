/**
 * Tests for the portal API: human task routes, their authorization, and the
 * server-sent event stream.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUILT_IN_ROLES, PERMISSIONS, ROLE_ADMIN, ROLE_PORTAL_USER, ROLE_USER } from "@shared/auth";
import type { HumanTask, PortalEvent, PortalUpload } from "@shared/portal";
import { AuthService, UserStore } from "@src/auth";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import {
  type CreateTaskInput,
  createHitlService,
  createUserDirectory,
  type HitlService,
  TaskStore,
  workDirTaskFiles,
} from "@src/hitl";
import { PortalUploads } from "@src/portal";
import { Elysia } from "elysia";
import { PortalEventHub } from "./portalEvents";
import { authRoutes } from "./routes/auth";
import { portalRoutes } from "./routes/portal";
import { authCheck } from "./server";

describe("portal API", () => {
  let ctx: TestDb;
  let store: UserStore;
  let auth: AuthService;
  let service: HitlService;
  let hub: PortalEventHub;
  let uploads: PortalUploads;
  let root: string;
  let app: ReturnType<typeof buildApp>;

  function buildApp() {
    return new Elysia()
      .onBeforeHandle((c) => authCheck(c as never, auth))
      .use(authRoutes(() => auth))
      .use(
        portalRoutes({
          getService: () => service,
          getHub: () => hub,
          getNotifier: () => undefined,
          getUserStore: () => undefined,
          getLaunchers: () => undefined,
          getUploads: () => uploads,
          getSubmissions: () => undefined,
          getSubmissionViews: () => undefined,
        }),
      );
  }

  async function seed(username: string, kind: "operator" | "portal", roleNames: string[]): Promise<void> {
    const user = store.createUser({ username, passwordHash: await auth.hashPassword("pw"), kind });
    store.setUserRoles(
      user.id,
      roleNames.map((n) => store.getRoleByName(n)!.id),
    );
  }

  async function login(username: string): Promise<string> {
    return (await auth.login(username, "pw"))?.token ?? "";
  }

  function req(method: string, path: string, token: string, body?: unknown): Request {
    return new Request(`http://localhost${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  function task(overrides: Partial<CreateTaskInput> = {}) {
    return service.createTask({
      source: { kind: "workflow", id: "run-1", ref: { runId: "run-1", stepSlug: "review", signalId: "s" } },
      title: "Approve invoice",
      assignees: { users: ["pat"] },
      ...overrides,
    });
  }

  beforeEach(async () => {
    ctx = createTestDb();
    store = new UserStore(ctx.db);
    auth = new AuthService(store, { passwordCost: { memoryCost: 256, timeCost: 1 } });
    for (const def of Object.values(BUILT_IN_ROLES)) {
      const role = store.createRole(def.name, def.description, true);
      if (def.permissions) store.setRolePermissions(role.id, def.permissions);
    }
    const chatOnly = store.createRole("chatters", undefined, false);
    store.setRolePermissions(chatOnly.id, [PERMISSIONS.CHAT_WRITE]);
    await seed("root", "operator", [ROLE_ADMIN]);
    await seed("alice", "operator", [ROLE_USER]);
    await seed("pat", "portal", [ROLE_PORTAL_USER]);
    await seed("carol", "operator", ["chatters"]);
    root = await mkdtemp(path.join(tmpdir(), "palim-tasks-"));
    uploads = new PortalUploads({
      db: ctx.db as never,
      dir: path.join(root, "pending"),
      workDir: path.join(root, "work"),
    });
    service = createHitlService({
      store: new TaskStore(ctx.db as never),
      directory: createUserDirectory(store),
      uploads,
      files: workDirTaskFiles(path.join(root, "work")),
    });
    hub = new PortalEventHub(service, auth);
    app = buildApp();
  });

  afterEach(async () => {
    hub.close();
    ctx.sqlite.close();
    await rm(root, { recursive: true, force: true });
  });

  describe("task routes", () => {
    test("lists the caller's tasks and their counts", async () => {
      const created = task({ dueAt: Date.now() + 60_000 });
      task({ assignees: { users: ["alice"] } });
      const token = await login("pat");

      const list = await app.handle(req("GET", "/api/portal/tasks", token));
      expect(list.status).toBe(200);
      const body = (await list.json()) as { tasks: HumanTask[]; nextCursor: string | null };
      expect(body.tasks.map((t) => t.id)).toEqual([created.id]);
      expect(body.tasks[0]!.canRespond).toBe(true);
      expect(body.tasks[0]!.source).toEqual({ kind: "workflow" });

      const counts = await app.handle(req("GET", "/api/portal/tasks/counts", token));
      expect(await counts.json()).toEqual({ open: 1, dueSoon: 1 });
    });

    test("an account without hitl permissions gets 403", async () => {
      const token = await login("carol");
      expect((await app.handle(req("GET", "/api/portal/tasks", token))).status).toBe(403);
      expect((await app.handle(req("GET", "/api/portal/events", token))).status).toBe(403);
    });

    test("pages with limit and cursor query parameters", async () => {
      task({ title: "first" });
      task({ title: "second" });
      const token = await login("pat");

      const first = (await (
        await app.handle(req("GET", "/api/portal/tasks?scope=mine&status=open&limit=1", token))
      ).json()) as { tasks: HumanTask[]; nextCursor: string | null };
      expect(first.tasks).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();

      const second = (await (
        await app.handle(req("GET", `/api/portal/tasks?limit=1&cursor=${encodeURIComponent(first.nextCursor!)}`, token))
      ).json()) as { tasks: HumanTask[] };
      expect(second.tasks).toHaveLength(1);
      expect(second.tasks[0]!.id).not.toBe(first.tasks[0]!.id);
    });

    test("rejects an invalid status filter", async () => {
      const token = await login("pat");
      expect((await app.handle(req("GET", "/api/portal/tasks?status=done", token))).status).toBe(400);
    });

    test("detail of a task the caller may not see answers 404", async () => {
      const hidden = task({ assignees: { users: ["alice"] } });
      const token = await login("pat");
      expect((await app.handle(req("GET", `/api/portal/tasks/${hidden.id}`, token))).status).toBe(404);
    });

    test("only assignees and managers can answer, also when others know the task's ID", async () => {
      const answer = async (id: string, username: string) => {
        const token = await login(username);
        return (await app.handle(req("POST", `/api/portal/tasks/${id}/complete`, token, { outcome: "approve" })))
          .status;
      };
      const mine = task();
      const byRole = task({ assignees: { roles: [ROLE_PORTAL_USER] } });

      // Not assigned: like a missing task. Without hitl:respond or a token: refused before the task is looked up.
      expect(await answer(mine.id, "alice")).toBe(404);
      expect(await answer(byRole.id, "alice")).toBe(404);
      expect(await answer(mine.id, "carol")).toBe(403);
      expect(await answer(mine.id, "nobody")).toBe(401);
      expect(service.getRecord(mine.id)!.status).toBe("open");
      expect(service.getRecord(byRole.id)!.status).toBe("open");

      expect(await answer(byRole.id, "pat")).toBe(200);
      expect(await answer(mine.id, "root")).toBe(200);
    });

    test("losing the assignment or the role takes effect for a session that is already open", async () => {
      const reassigned = task();
      const byRole = task({ assignees: { roles: ["chatters"] } });
      const pat = store.getUserByUsername("pat")!;
      const portalUser = store.getRoleByName(ROLE_PORTAL_USER)!;
      const chatters = store.getRoleByName("chatters")!;
      store.setUserRoles(pat.id, [portalUser.id, chatters.id]);
      const token = await login("pat");
      const open = async (id: string) => (await app.handle(req("GET", `/api/portal/tasks/${id}`, token))).status;
      const answer = async (id: string) =>
        (await app.handle(req("POST", `/api/portal/tasks/${id}/complete`, token, { outcome: "approve" }))).status;
      expect(await open(reassigned.id)).toBe(200);
      expect(await open(byRole.id)).toBe(200);

      const manager = { userId: store.getUserByUsername("root")!.id, roleNames: [ROLE_ADMIN], canManage: true };
      service.reassignTask(reassigned.id, manager, { users: ["alice"] });
      store.setUserRoles(pat.id, [portalUser.id]);

      expect(await answer(reassigned.id)).toBe(404);
      expect(await answer(byRole.id)).toBe(404);
      expect(service.getRecord(reassigned.id)!.status).toBe("open");
      expect(service.getRecord(byRole.id)!.status).toBe("open");
    });

    test("answers a task once; validation errors keep it open", async () => {
      const created = task({ requireComment: true });
      const token = await login("pat");

      const invalid = await app.handle(
        req("POST", `/api/portal/tasks/${created.id}/complete`, token, { outcome: "approve" }),
      );
      expect(invalid.status).toBe(422);

      const ok = await app.handle(
        req("POST", `/api/portal/tasks/${created.id}/complete`, token, {
          outcome: "approve",
          comment: "looks good",
          version: created.version,
        }),
      );
      expect(ok.status).toBe(200);
      const { task: done } = (await ok.json()) as { task: HumanTask };
      expect(done.completion).toMatchObject({ outcome: "approve", comment: "looks good", by: { username: "pat" } });

      const again = await app.handle(
        req("POST", `/api/portal/tasks/${created.id}/complete`, token, { outcome: "reject", comment: "x" }),
      );
      expect(again.status).toBe(409);
    });

    test("an answer brings the files uploaded for its task", async () => {
      const form = {
        version: 1,
        schema: { type: "object", required: ["scan"], properties: { scan: { type: "object", format: "file" } } },
      };
      const created = task({ form });
      const hidden = task({ form, assignees: { users: ["alice"] } });
      const token = await login("pat");
      const upload = (taskId: string) => {
        const body = new FormData();
        body.append("field", "scan");
        body.append("file", new File(["hello"], "scan.txt", { type: "text/plain" }));
        return app.handle(
          new Request(`http://localhost/api/portal/tasks/${taskId}/uploads`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body,
          }),
        );
      };
      const answer = (data: unknown, version?: number) =>
        app.handle(
          req("POST", `/api/portal/tasks/${created.id}/complete`, token, { outcome: "approve", data, version }),
        );

      expect((await upload(hidden.id)).status).toBe(404);
      const { id } = (await (await upload(created.id)).json()) as PortalUpload;

      const missing = await answer({ scan: { id: "nope" } });
      expect(missing.status).toBe(422);
      expect(await missing.json()).toMatchObject({ details: [{ path: "/scan", code: "file" }] });

      // A refused answer leaves no copy and keeps the upload.
      expect((await answer({ scan: { id } }, 99)).status).toBe(409);
      expect(await readdir(path.join(root, "work/uploads/portal"))).toEqual([]);

      const ok = await answer({ scan: { id } });
      expect(ok.status).toBe(200);
      const { task: done } = (await ok.json()) as { task: HumanTask };
      const { scan } = done.completion!.data as { scan: { path: string } };
      expect(scan).toMatchObject({ name: "scan.txt", mimeType: "text/plain", size: 5 });
      expect(await Bun.file(path.join(root, "work", scan.path)).text()).toBe("hello");
      expect(await readdir(path.join(root, "pending"))).toEqual([]);
      expect((await upload(created.id)).status).toBe(404);
    });

    test("serves the files a task shows while they are unchanged", async () => {
      await Bun.write(path.join(root, "work/receipt.svg"), "<svg/>");
      const raw = {
        version: 1,
        schema: { type: "object", properties: {} },
        layout: [{ type: "files", files: ["receipt.svg"] }],
      };
      const created = task({ form: await service.prepareTaskForm(raw) });
      const hidden = task({ form: await service.prepareTaskForm(raw), assignees: { users: ["alice"] } });
      const fileId = (created.form!.layout as { files: { id: string }[] }[])[0]!.files[0]!.id;
      const token = await login("pat");
      const get = (taskId: string, query = "") =>
        app.handle(req("GET", `/api/portal/tasks/${taskId}/files/${fileId}${query}`, token));

      const res = await get(created.id);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("<svg/>");
      expect(res.headers.get("content-type")).toBe("image/svg+xml");
      expect(res.headers.get("content-security-policy")).toContain("sandbox");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const download = await get(created.id, "?download=1");
      expect(download.headers.get("content-type")).toBe("application/octet-stream");
      expect(download.headers.get("content-disposition")).toStartWith('attachment; filename="receipt.svg"');

      expect((await get(hidden.id)).status).toBe(404);
      await Bun.write(path.join(root, "work/receipt.svg"), "<svg></svg>");
      expect((await get(created.id)).status).toBe(409);
    });

    test("cancel and reassign need hitl:manage", async () => {
      const created = task();
      const pat = await login("pat");
      const root = await login("root");

      expect((await app.handle(req("POST", `/api/portal/tasks/${created.id}/cancel`, pat, {}))).status).toBe(403);
      expect(
        (await app.handle(req("PATCH", `/api/portal/tasks/${created.id}/assignees`, pat, { users: ["pat"] }))).status,
      ).toBe(403);

      const reassigned = await app.handle(
        req("PATCH", `/api/portal/tasks/${created.id}/assignees`, root, { users: ["alice"] }),
      );
      expect(reassigned.status).toBe(200);
      const cancelled = await app.handle(
        req("POST", `/api/portal/tasks/${created.id}/cancel`, root, { reason: "duplicate" }),
      );
      expect(cancelled.status).toBe(200);
      expect(((await cancelled.json()) as { task: HumanTask }).task.status).toBe("cancelled");
    });

    test("me returns the portal URL (null when unset)", async () => {
      const token = await login("pat");
      const me = (await (await app.handle(req("GET", "/api/auth/me", token))).json()) as { portalUrl: unknown };
      expect(me.portalUrl).toBeNull();
    });
  });

  describe("event stream", () => {
    /** Opens a stream and returns a reader yielding parsed events. */
    async function openStream(username: string) {
      const res = await app.handle(req("GET", "/api/portal/events", await login(username)));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toStartWith("text/event-stream");
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      return {
        /** Reads the next event (skips heartbeats). */
        async next(): Promise<PortalEvent> {
          for (;;) {
            const end = buffer.indexOf("\n\n");
            if (end !== -1) {
              const frame = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const data = frame.split("\n").find((l) => l.startsWith("data: "));
              if (data) return JSON.parse(data.slice(6)) as PortalEvent;
              continue;
            }
            const { value, done } = await reader.read();
            if (done) throw new Error("stream closed");
            buffer += decoder.decode(value);
          }
        },
        cancel: () => reader.cancel(),
      };
    }

    test("starts with the counts and delivers task changes to the people who can see them", async () => {
      const pat = await openStream("pat");
      const alice = await openStream("alice");
      expect(await pat.next()).toEqual({ type: "ready", counts: { open: 0, dueSoon: 0 } });
      expect((await alice.next()).type).toBe("ready");

      const created = task();
      const patCreated = await pat.next();
      expect(patCreated).toMatchObject({ type: "task_created", task: { id: created.id }, counts: { open: 1 } });

      // Reassigning moves the task from pat to alice; alice never saw it before.
      const root = await login("root");
      await app.handle(req("PATCH", `/api/portal/tasks/${created.id}/assignees`, root, { users: ["alice"] }));
      expect(await pat.next()).toEqual({ type: "task_removed", taskId: created.id, counts: { open: 0, dueSoon: 0 } });
      expect(await alice.next()).toMatchObject({ type: "task_created", task: { id: created.id } });

      await app.handle(
        req("POST", `/api/portal/tasks/${created.id}/complete`, await login("alice"), { outcome: "approve" }),
      );
      expect(await alice.next()).toMatchObject({
        type: "task_updated",
        task: { id: created.id, status: "completed" },
        counts: { open: 0 },
      });

      await pat.cancel();
      await alice.cancel();
    });

    test("closes the stream when the token is revoked", async () => {
      const token = await login("pat");
      const res = await app.handle(req("GET", "/api/portal/events", token));
      const reader = res.body!.getReader();
      await reader.read(); // ready

      await auth.logout(token);
      task();

      expect((await reader.read()).done).toBe(true);
      expect(hub.size).toBe(0);
    });
  });
});
