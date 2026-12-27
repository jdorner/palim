/**
 * Tests for the portal submission API: status, tasks, messages with files,
 * who sees what, and live events.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUILT_IN_ROLES, PERMISSIONS, ROLE_ADMIN, ROLE_PORTAL_USER } from "@shared/auth";
import type { PortalEvent, PortalSubmissionDetail, PortalSubmissionPage } from "@shared/portal";
import { AuthService, UserStore } from "@src/auth";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import { createHitlService, createUserDirectory, type HitlService, TaskStore, workDirTaskFiles } from "@src/hitl";
import {
  createPortalApi,
  createPortalLauncherRegistry,
  createSubmissionViews,
  type PortalApi,
  PortalSubmissions,
} from "@src/portal";
import { Elysia } from "elysia";
import { PortalEventHub } from "./portalEvents";
import { portalRoutes } from "./routes/portal";
import { authCheck } from "./server";

describe("portal submission API", () => {
  let ctx: TestDb;
  let store: UserStore;
  let auth: AuthService;
  let service: HitlService;
  let submissions: PortalSubmissions;
  let portal: PortalApi;
  let hub: PortalEventHub;
  let workDir: string;
  let app: { handle(request: Request): Promise<Response> };
  let runs: Map<string, "active" | "completed" | "failed">;

  async function seed(username: string, kind: "operator" | "portal", roleNames: string[]): Promise<void> {
    const user = store.createUser({ username, passwordHash: await auth.hashPassword("pw"), kind });
    store.setUserRoles(
      user.id,
      roleNames.map((n) => store.getRoleByName(n)!.id),
    );
  }

  const login = async (username: string) => (await auth.login(username, "pw"))?.token ?? "";
  const userId = (username: string) => store.getUserByUsername(username)!.id;

  async function get(username: string, url: string): Promise<Response> {
    return app.handle(
      new Request(`http://localhost/api/portal/${url}`, {
        headers: { Authorization: `Bearer ${await login(username)}` },
      }),
    );
  }

  /** Records a submission with a running run. */
  function submit(username: string, workflow = "leave") {
    return submissions.once(
      { userId: userId(username), workflow, clientKey: crypto.randomUUID() },
      "Leave request",
      async (open) => {
        runs.set(open(), "active");
      },
    );
  }

  function ask(runId: string, assignees: { users?: string[]; roles?: string[] }, title = "Check") {
    return service.createTask({
      source: { kind: "workflow", id: runId, ref: { runId, stepSlug: "secret-step", signalId: "s" } },
      title,
      assignees,
    });
  }

  const detail = async (username: string, id: string) =>
    ((await (await get(username, `submissions/${id}`)).json()) as { submission: PortalSubmissionDetail }).submission;

  beforeEach(async () => {
    ctx = createTestDb();
    store = new UserStore(ctx.db);
    auth = new AuthService(store, { passwordCost: { memoryCost: 256, timeCost: 1 } });
    for (const def of Object.values(BUILT_IN_ROLES)) {
      const role = store.createRole(def.name, def.description, true);
      if (def.permissions) store.setRolePermissions(role.id, def.permissions);
    }
    const starters = store.createRole("starters", undefined, false);
    store.setRolePermissions(starters.id, [PERMISSIONS.PORTAL_START]);
    await seed("root", "operator", [ROLE_ADMIN]);
    await seed("sam", "portal", ["starters", ROLE_PORTAL_USER]);
    await seed("only-start", "portal", ["starters"]);
    await seed("pat", "portal", [ROLE_PORTAL_USER]);

    workDir = await mkdtemp(path.join(tmpdir(), "palim-submissions-"));
    const files = workDirTaskFiles(workDir);
    service = createHitlService({
      store: new TaskStore(ctx.db as never),
      directory: createUserDirectory(store),
      files,
    });
    submissions = new PortalSubmissions(ctx.db as never);
    runs = new Map();
    const launchers = createPortalLauncherRegistry({ describeRunAs: () => null });
    portal = createPortalApi({ launchers, submissions, files });
    portal.registerLauncherProvider({
      list: () => [],
      start: async () => {},
      runState: (runId) => runs.get(runId) ?? null,
    });
    const views = createSubmissionViews({ submissions, launchers, hitl: service, files });
    hub = new PortalEventHub(service, auth, submissions);
    app = new Elysia()
      .onBeforeHandle((c) => authCheck(c as never, auth))
      .use(
        portalRoutes({
          getService: () => service,
          getHub: () => hub,
          getNotifier: () => undefined,
          getUserStore: () => undefined,
          getLaunchers: () => launchers,
          getUploads: () => undefined,
          getSubmissions: () => submissions,
          getSubmissionViews: () => views,
        }),
      );
  });

  afterEach(async () => {
    hub.close();
    ctx.sqlite.close();
    await rm(workDir, { recursive: true, force: true });
  });

  test("follows a run from start to end", async () => {
    const { id, runId } = await submit("sam");
    expect(await detail("sam", id)).toMatchObject({
      title: "Leave request",
      workflow: "leave",
      status: "running",
      tasks: [],
      messages: [],
    });

    const review = ask(runId, { users: ["pat"] }, "Approve Sam's leave");
    const inReview = await detail("sam", id);
    expect(inReview.status).toBe("in_review");
    // Neither the task, its step, nor the reviewer.
    expect(JSON.stringify(inReview)).not.toMatch(/Approve|secret-step|pat/);

    const mine = ask(runId, { users: ["sam"] }, "Add the certificate");
    expect(await detail("sam", id)).toMatchObject({
      status: "waiting_for_you",
      tasks: [{ id: mine.id, title: "Add the certificate" }],
    });

    service.expireTask(mine.id);
    service.expireTask(review.id);
    expect((await detail("sam", id)).status).toBe("running");
    runs.set(runId, "completed");
    expect((await detail("sam", id)).status).toBe("done");
    runs.set(runId, "failed");
    expect((await detail("sam", id)).status).toBe("failed");
  });

  test("a task waits only for someone who may answer it and is assigned", async () => {
    const starter = await submit("only-start");
    ask(starter.runId, { users: ["only-start"] });
    expect(await detail("only-start", starter.id)).toMatchObject({ status: "in_review", tasks: [] });

    // An admin may answer every task, but this one is not theirs.
    const admin = await submit("root");
    ask(admin.runId, { users: ["pat"] });
    expect((await detail("root", admin.id)).status).toBe("in_review");
  });

  test("everyone sees only their own submissions, admins included", async () => {
    const { id, runId } = await submit("sam");
    await Bun.write(path.join(workDir, "a.txt"), "a");
    await portal.sendMessage(runId, { body: "", files: ["a.txt"] });
    const fileId = (await detail("sam", id)).messages[0]!.files[0]!.id;
    for (const other of ["only-start", "root"]) {
      expect((await get(other, `submissions/${id}`)).status).toBe(404);
      expect((await get(other, `submissions/${id}/files/${fileId}`)).status).toBe(404);
      expect(((await (await get(other, "submissions")).json()) as PortalSubmissionPage).submissions).toEqual([]);
    }
    // Without portal:start there are no submissions at all.
    expect((await get("pat", "submissions")).status).toBe(403);
    expect((await get("pat", `submissions/${id}`)).status).toBe(403);
  });

  test("lists the newest first, in pages", async () => {
    const made = [];
    for (let i = 0; i < 5; i++) made.push((await submit("sam")).id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const page = (await (await get("sam", `submissions?limit=2${query}`)).json()) as PortalSubmissionPage;
      expect(page.submissions.length).toBeLessThanOrEqual(2);
      seen.push(...page.submissions.map((s) => s.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.toSorted()).toEqual(made.toSorted());
    expect((await get("sam", "submissions?cursor=nonsense")).status).toBe(400);
  });

  test("shows messages with files, and no file whose content changed", async () => {
    const { id, runId } = await submit("sam");
    await mkdir(path.join(workDir, "reports"));
    const file = path.join(workDir, "reports/result.txt");
    await Bun.write(file, "12 bookings");
    expect(await portal.sendMessage(runId, { body: "Working on it", files: [] })).toBe(true);
    // As a step passes them: a path, and a template that gave a list of file objects.
    const list = JSON.stringify([{ path: "reports/result.txt", name: "Result.txt" }]);
    expect(await portal.sendMessage(runId, { body: "**Done**", files: ["reports/result.txt", list] })).toBe(true);

    const { messages } = await detail("sam", id);
    expect(messages.map((m) => m.body)).toEqual(["Working on it", "**Done**"]);
    expect(messages[1]!.files.map((f) => f.name)).toEqual(["result.txt", "Result.txt"]);
    expect(messages[1]!.files[0]).not.toHaveProperty("path");

    const url = `submissions/${id}/files/${messages[1]!.files[0]!.id}`;
    const shown = await get("sam", url);
    expect(await shown.text()).toBe("12 bookings");
    expect(shown.headers.get("content-security-policy")).toContain("sandbox");
    expect((await get("sam", `${url}?download=1`)).headers.get("content-disposition")).toStartWith("attachment");
    await Bun.write(file, "13 bookings");
    expect((await get("sam", url)).status).toBe(409);
    await rm(file);
    expect((await get("sam", url)).status).toBe(404);
  });

  test("refuses empty messages and files it cannot show; other runs get none", async () => {
    const { runId } = await submit("sam");
    await expect(portal.sendMessage(runId, { body: "  ", files: [] })).rejects.toThrow("empty");
    await expect(portal.sendMessage(runId, { body: "x", files: ["missing.txt"] })).rejects.toThrow("was not found");
    await expect(portal.sendMessage(runId, { body: "x", files: ["../../etc/passwd"] })).rejects.toThrow();
    expect(await portal.sendMessage("run-by-hand", { body: "x", files: [] })).toBe(false);
  });

  test("deleting the run deletes the submission", async () => {
    const { id, runId } = await submit("sam");
    const kept = await submit("sam");
    await portal.sendMessage(runId, { body: "x", files: [] });
    portal.forgetRuns([runId, "unknown"]);
    expect((await get("sam", `submissions/${id}`)).status).toBe(404);
    expect(submissions.messages(id)).toEqual([]);
    expect((await get("sam", `submissions/${kept.id}`)).status).toBe(200);
  });

  describe("event stream", () => {
    async function open(username: string) {
      const res = await get(username, "events");
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      return async (): Promise<PortalEvent> => {
        const { value } = await reader.read();
        const data = decoder
          .decode(value)
          .split("\n")
          .find((l) => l.startsWith("data: "));
        return JSON.parse(data!.slice(6)) as PortalEvent;
      };
    }

    test("tells only the submitter about changes of a submission", async () => {
      const next = await open("only-start");
      const other = await open("sam");
      expect(await next()).toEqual({ type: "ready", counts: { open: 0, dueSoon: 0 } });
      expect((await other()).type).toBe("ready");

      const { id, runId } = await submit("only-start");
      const changed: PortalEvent = { type: "submission_changed", submissionId: id };
      expect(await next()).toEqual(changed);
      // Without hitl:respond the task itself is not sent, only that the submission changed.
      ask(runId, { users: ["only-start"] }, "Yours");
      expect(await next()).toEqual(changed);
      await portal.sendMessage(runId, { body: "hi", files: [] });
      expect(await next()).toEqual(changed);
      portal.runChanged(runId);
      expect(await next()).toEqual(changed);
      portal.forgetRuns([runId]);
      expect(await next()).toEqual(changed);

      // Sam's stream saw none of that: the first event after `ready` is Sam's own.
      const own = await submit("sam");
      expect(await other()).toEqual({ type: "submission_changed", submissionId: own.id });
    });
  });
});
