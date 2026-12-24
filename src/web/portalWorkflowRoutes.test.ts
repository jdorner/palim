/**
 * Tests for the portal workflow launcher API: listing, uploading, starting,
 * validation, visibility by role, and authorization.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUILT_IN_ROLES, PERMISSIONS, ROLE_ADMIN, ROLE_PORTAL_USER } from "@shared/auth";
import type { FormFile, FormSpec } from "@shared/forms";
import type { PortalUpload, PortalWorkflow } from "@shared/portal";
import { AuthService, UserStore } from "@src/auth";
import { createTestDb, type TestDb } from "@src/auth/testDb";
import {
  createPortalLauncherRegistry,
  describeRunAsUser,
  formHash,
  type PortalLauncherDef,
  type PortalLauncherRegistry,
  PortalSubmissions,
  PortalUploads,
} from "@src/portal";
import { Elysia } from "elysia";
import { portalUploadRoutes } from "./routes/portal/uploads";
import { portalWorkflowRoutes } from "./routes/portal/workflows";
import { authCheck } from "./server";

/** A 1x1 PNG. */
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

/** A required list of images, at most 1 MB each. */
const fileForm: FormSpec = {
  version: 1,
  schema: {
    type: "object",
    required: ["receipts"],
    properties: {
      receipts: { type: "array", items: { type: "object", format: "file", accept: "image/*", maxSizeMb: 1 } },
      note: { type: "string" },
    },
  },
};

describe("portal workflow API", () => {
  let ctx: TestDb;
  let store: UserStore;
  let auth: AuthService;
  let registry: PortalLauncherRegistry;
  let workDir: string;
  let launchers: PortalLauncherDef[];
  let started: { name: string; payload: unknown; initiatorUserId: string; runId: string }[];
  let submissions: PortalSubmissions;
  let failStart: boolean;
  let app: ReturnType<typeof buildApp>;

  function buildApp() {
    const uploads = new PortalUploads({ db: ctx.db as never, dir: path.join(workDir, "pending"), workDir });
    submissions = new PortalSubmissions(ctx.db as never);
    const getLaunchers = () => registry;
    const getUploads = () => uploads;
    return new Elysia()
      .onBeforeHandle((c) => authCheck(c as never, auth))
      .use(portalWorkflowRoutes({ getLaunchers, getUploads, getSubmissions: () => submissions }))
      .use(portalUploadRoutes({ getLaunchers, getUploads, getService: () => undefined }));
  }

  async function seed(username: string, kind: "operator" | "portal", roleNames: string[]): Promise<string> {
    const user = store.createUser({ username, passwordHash: await auth.hashPassword("pw"), kind });
    store.setUserRoles(
      user.id,
      roleNames.map((n) => store.getRoleByName(n)!.id),
    );
    return user.id;
  }

  async function login(username: string): Promise<string> {
    return (await auth.login(username, "pw"))?.token ?? "";
  }

  function launcher(overrides: Partial<PortalLauncherDef> = {}): PortalLauncherDef {
    return {
      name: "receipts",
      title: "Receipts",
      description: null,
      form: fileForm,
      roles: [],
      runAsUserId: store.getUserByUsername("owner")!.id,
      ...overrides,
    };
  }

  /** Starts a launcher like the portal does. */
  function start(
    token: string,
    data: unknown,
    { name = "receipts", ...overrides }: { name?: string; formHash?: string; clientKey?: string } = {},
  ) {
    return app.handle(
      new Request(`http://localhost/api/portal/workflows/${name}/start`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          data,
          formHash: formHash(launchers.find((l) => l.name === name)!.form),
          clientKey: crypto.randomUUID(),
          ...overrides,
        }),
      }),
    );
  }

  function upload(token: string, file: File, field = "receipts", name = "receipts") {
    const form = new FormData();
    form.append("field", field);
    form.append("file", file);
    return app.handle(
      new Request(`http://localhost/api/portal/workflows/${name}/uploads`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      }),
    );
  }

  async function uploaded(token: string, file: File): Promise<{ id: string }> {
    const res = await upload(token, file);
    expect(res.status).toBe(201);
    return { id: ((await res.json()) as PortalUpload).id };
  }

  const pending = () => readdir(path.join(workDir, "pending"));

  const png = () => new File([PNG], "../../evil name?.png", { type: "image/png" });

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
    const accounting = store.createRole("accounting", undefined, false);
    store.setRolePermissions(accounting.id, [PERMISSIONS.PORTAL_START]);
    await seed("owner", "operator", [ROLE_ADMIN]);
    await seed("sam", "portal", ["starters"]);
    await seed("acc", "portal", ["accounting"]);
    await seed("pat", "portal", [ROLE_PORTAL_USER]);

    workDir = await mkdtemp(path.join(tmpdir(), "palim-portal-"));
    launchers = [launcher()];
    started = [];
    failStart = false;
    registry = createPortalLauncherRegistry({ describeRunAs: (id) => describeRunAsUser(store, id) });
    registry.register({
      list: () => launchers,
      start: async (name, payload, initiatorUserId, runId) => {
        // A run's first step may already send a message.
        expect(submissions.hasRun(runId)).toBe(true);
        if (failStart) throw new Error("queue down");
        started.push({ name, payload, initiatorUserId, runId });
      },
      runState: () => "active",
    });
    app = buildApp();
  });

  afterEach(async () => {
    ctx.sqlite.close();
    await rm(workDir, { recursive: true, force: true });
  });

  test("lists visible launchers without roles or run-as", async () => {
    launchers = [launcher(), launcher({ name: "invoices", title: "Invoices", roles: ["accounting"] })];
    const body = (await (
      await app.handle(
        new Request("http://localhost/api/portal/workflows", {
          headers: { Authorization: `Bearer ${await login("sam")}` },
        }),
      )
    ).json()) as PortalWorkflow[];
    expect(body.map((w) => w.name)).toEqual(["receipts"]);
    expect(body[0]).not.toHaveProperty("roles");
    expect(body[0]).not.toHaveProperty("runAsUserId");

    const acc = (await (
      await app.handle(
        new Request("http://localhost/api/portal/workflows", {
          headers: { Authorization: `Bearer ${await login("acc")}` },
        }),
      )
    ).json()) as PortalWorkflow[];
    expect(acc.map((w) => w.name)).toEqual(["invoices", "receipts"]);
  });

  test("an account without portal:start gets 403", async () => {
    const token = await login("pat");
    const res = await app.handle(
      new Request("http://localhost/api/portal/workflows", { headers: { Authorization: `Bearer ${token}` } }),
    );
    expect(res.status).toBe(403);
    expect((await start(token, {})).status).toBe(403);
    expect((await upload(token, png())).status).toBe(403);
  });

  test("starts a run as the run-as account with the uploaded files", async () => {
    const token = await login("sam");
    const receipts = [await uploaded(token, png()), await uploaded(token, png())];
    expect(await pending()).toHaveLength(2);

    const res = await start(token, { receipts, admin: true });
    expect(res.status).toBe(202);
    expect(started).toHaveLength(1);
    const { runId, submissionId } = (await res.json()) as { runId: string; submissionId: string };
    expect(runId).toBe(started[0]!.runId);
    const submission = submissions.get(submissionId, store.getUserByUsername("sam")!.id);
    expect(submission).toMatchObject({ workflow: "receipts", title: "Receipts", runId });

    const { payload, initiatorUserId } = started[0]!;
    expect(initiatorUserId).toBe(store.getUserByUsername("owner")!.id);
    const p = payload as { data: { receipts: FormFile[]; note: unknown }; submittedBy: { username: string } };
    expect(p).not.toHaveProperty("file");
    // Files with the same name do not overwrite each other; empty fields arrive as null.
    expect(p.data).toEqual({
      receipts: [
        { path: expect.any(String), name: "evil name_.png", mimeType: "image/png", size: PNG.length },
        { path: expect.any(String), name: "evil name_-2.png", mimeType: "image/png", size: PNG.length },
      ],
      note: null,
    });
    expect(p.submittedBy.username).toBe("sam");
    for (const file of p.data.receipts) {
      expect(file.path).toMatch(/^uploads\/portal\/[0-9a-f-]{36}\/evil name_(-2)?\.png$/);
      expect(await Bun.file(path.join(workDir, file.path)).bytes()).toEqual(PNG);
    }
    expect(await pending()).toEqual([]);
  });

  test("a hidden launcher answers 404", async () => {
    launchers = [launcher({ roles: ["accounting"] })];
    const token = await login("sam");
    expect((await start(token, {})).status).toBe(404);
    expect((await upload(token, png())).status).toBe(404);
  });

  test("refuses files that are too large, of the wrong type, or for another field", async () => {
    const token = await login("sam");
    const big = new File([PNG, new Uint8Array(1024 * 1024)], "big.png", { type: "image/png" });
    expect((await upload(token, big)).status).toBe(413);
    // The content decides, not the claimed type.
    expect((await upload(token, new File(["%PDF-1.7\n"], "a.png", { type: "image/png" }))).status).toBe(415);
    expect((await upload(token, new File(["hello"], "notes.txt", { type: "text/plain" }))).status).toBe(415);
    expect((await upload(token, png(), "note")).status).toBe(400);
    expect((await upload(token, new File([], "empty.png"))).status).toBe(400);
  });

  test("refuses the upload of another user and one that was discarded", async () => {
    const sam = await login("sam");
    const acc = await login("acc");
    const ref = await uploaded(acc, png());
    const missing = [{ path: "/receipts", code: "file" }];
    const foreign = await start(sam, { receipts: [ref] });
    expect(foreign.status).toBe(422);
    expect(((await foreign.json()) as { details: unknown }).details).toEqual(missing);

    const discard = (token: string) =>
      app.handle(
        new Request(`http://localhost/api/portal/workflows/receipts/uploads/${ref.id}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
    expect((await discard(sam)).status).toBe(404);
    expect((await discard(acc)).status).toBe(200);
    expect(await pending()).toEqual([]);
    expect((await start(acc, { receipts: [ref] })).status).toBe(422);
    expect(started).toHaveLength(0);
  });

  test("validates form data against the form", async () => {
    const token = await login("sam");
    expect((await start(token, [])).status).toBe(422);
    const invalid = await start(token, { note: 5 });
    expect(invalid.status).toBe(422);
    expect(((await invalid.json()) as { details: unknown }).details).toEqual([
      { path: "/receipts", code: "required" },
      { path: "/note", code: "type" },
    ]);
  });

  test("sending the same submission again starts one run", async () => {
    const token = await login("sam");
    const data = { receipts: [await uploaded(token, png())] };
    const clientKey = crypto.randomUUID();
    const [first, second] = await Promise.all([start(token, data, { clientKey }), start(token, data, { clientKey })]);
    const third = await start(token, data, { clientKey });
    expect([first.status, second.status, third.status]).toEqual([202, 202, 202]);
    expect(started).toHaveLength(1);
    expect(await second.json()).toEqual(await first.json());

    // The key belongs to the user.
    const acc = await login("acc");
    await start(acc, { receipts: [await uploaded(acc, png())] }, { clientKey });
    expect(started).toHaveLength(2);
  });

  test("a start that fails leaves no submission", async () => {
    failStart = true;
    const token = await login("sam");
    const data = { receipts: [await uploaded(token, png())] };
    const clientKey = crypto.randomUUID();
    expect((await start(token, data, { clientKey })).status).toBe(500);
    expect(submissions.list(store.getUserByUsername("sam")!.id, 10)).toEqual([]);

    failStart = false;
    expect((await start(token, data, { clientKey })).status).toBe(202);
  });

  test("refuses data of a form that has changed", async () => {
    const res = await start(await login("sam"), {}, { formHash: "old" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "formChanged" });
  });

  test("refuses to start without a usable run-as account and keeps the uploads for another try", async () => {
    launchers = [launcher({ runAsUserId: null })];
    const token = await login("sam");
    const data = { receipts: [await uploaded(token, png())] };
    const clientKey = crypto.randomUUID();
    expect((await start(token, data, { clientKey })).status).toBe(409);

    // Portal accounts can never be run-as accounts.
    launchers = [launcher({ runAsUserId: store.getUserByUsername("acc")!.id })];
    expect((await start(token, data, { clientKey })).status).toBe(409);
    expect(started).toHaveLength(0);
    expect(await readdir(path.join(workDir, "uploads/portal"))).toEqual([]);

    launchers = [launcher()];
    expect((await start(token, data, { clientKey })).status).toBe(202);
  });
});
