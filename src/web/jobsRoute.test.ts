import { beforeEach, describe, expect, test } from "bun:test";
import { PERMISSIONS, type PermissionSet } from "@shared/auth";
import { buildAbility, type ResolvedPrincipal } from "@src/auth";
import { Elysia } from "elysia";
import { QueueMonitor } from "./monitor";
import { jobRoutes } from "./routes/jobs";
import { authCheck } from "./server";

/** Principals by bearer token. */
const PRINCIPALS: Record<string, ResolvedPrincipal> = {
  chatter: principal("chatter", [PERMISSIONS.CHAT_WRITE]),
  other: principal("other", [PERMISSIONS.CHAT_WRITE]),
  reader: principal("reader", []),
  manager: principal("manager", [PERMISSIONS.JOBS_WRITE]),
};

function principal(id: string, permissions: PermissionSet): ResolvedPrincipal {
  return {
    user: { id, username: id, roles: [], kind: "operator" },
    isAdmin: false,
    permissions: [...permissions],
    ability: buildAbility({ userId: id, isAdmin: false, permissions }),
    sessionOrigin: "login",
  };
}

describe("POST /api/jobs/:jobId/cancel permissions", () => {
  let cancelled: string[];
  let call: (token: string, method: string, path: string) => Promise<number>;

  beforeEach(async () => {
    cancelled = [];
    const jobs = [
      { id: "chat-job", data: { context: { source: "chat", id: "c1" }, initiatorUserId: "chatter" } },
      { id: "reader-chat-job", data: { context: { source: "chat", id: "c2" }, initiatorUserId: "reader" } },
      { id: "agent-job", data: { initiatorUserId: "chatter" } },
    ].map((job) => ({ ...job, name: job.id, state: "active", timestamp: Date.now() }));
    const queue = {
      name: "chat",
      onEvent: () => {},
      getAllJobs: async () => jobs,
      getJob: async (id: string) => jobs.find((j) => j.id === id) ?? null,
      cancelJob: async (id: string) => {
        cancelled.push(id);
        return "cancelled";
      },
    } as never;
    const monitor = new QueueMonitor([]);
    await monitor.addQueues([queue]);
    const auth = { resolveToken: (token: string) => PRINCIPALS[token] ?? null };
    const app = new Elysia().onBeforeHandle((c) => authCheck(c as never, auth as never)).use(jobRoutes(monitor));
    call = async (token, method, path) => {
      const headers = { Authorization: `Bearer ${token}` };
      return (await app.handle(new Request(`http://localhost${path}`, { method, headers }))).status;
    };
  });

  test("chat:write stops the caller's own chat job", async () => {
    expect(await call("chatter", "POST", "/api/jobs/chat-job/cancel")).toBe(200);
    expect(cancelled).toEqual(["chat-job"]);
  });

  test("chat:write stops nothing else", async () => {
    expect(await call("other", "POST", "/api/jobs/chat-job/cancel")).toBe(404);
    expect(await call("chatter", "POST", "/api/jobs/agent-job/cancel")).toBe(403);
    expect(await call("chatter", "POST", "/api/jobs/missing/cancel")).toBe(403);
    expect(cancelled).toEqual([]);
  });

  test("chat:write neither retries nor deletes the caller's own chat job", async () => {
    expect(await call("chatter", "POST", "/api/jobs/chat-job/retry")).toBe(403);
    expect(await call("chatter", "DELETE", "/api/jobs/chat-job")).toBe(403);
  });

  test("without chat:write or jobs:write, not even the own chat job can be stopped", async () => {
    expect(await call("reader", "POST", "/api/jobs/reader-chat-job/cancel")).toBe(403);
    expect(cancelled).toEqual([]);
  });

  test("jobs:write cancels other jobs, but not other users' chat jobs", async () => {
    expect(await call("manager", "POST", "/api/jobs/agent-job/cancel")).toBe(200);
    expect(await call("manager", "POST", "/api/jobs/chat-job/cancel")).toBe(404);
    expect(cancelled).toEqual(["agent-job"]);
  });
});
