import { beforeEach, describe, expect, test } from "bun:test";
import type { ExtensionContext, Logger, RouteHandler } from "@ext/types";
import type { ResolvedPrincipal } from "@src/auth";
import { buildAbility } from "@src/auth";
import { createWorkflowTestDb } from "@src/test/db";
import { setPrincipal } from "@src/web/auth";
import { requestHasPermission, requestIsAdmin, requestUserId, requestUsername } from "@src/web/triggerOwnership";
import type { Context } from "elysia";
import * as dagRunStore from "../dagRunStore";
import { createWorkflowRuns, type StepsQueue } from "../workflowRuns";
import { registerRunsRoutes } from "./runs";
import type { WorkflowRouteDeps } from "./types";

/** Registers the run routes against a capturing ctx and returns the handler of one route. */
function routeHandler(route: string): RouteHandler {
  const handlers = new Map<string, RouteHandler>();
  const ctx = {
    routes: { register: (method: string, path: string, h: RouteHandler) => handlers.set(`${method} ${path}`, h) },
    auth: { requestUserId, requestUsername, requestIsAdmin, requestHasPermission },
  } as unknown as ExtensionContext;
  const log = { info() {}, warn() {}, error() {}, debug() {} } as unknown as Logger;
  const runs = createWorkflowRuns({
    stepsQueue: {
      getAllJobs: async () => [],
      onEvent() {},
      cancelJob: async () => "cancelled",
      removeJobs: async () => [],
    } as unknown as StepsQueue,
    flowProducer: {} as never,
    sessionFactory: {} as never,
    log,
    broadcast() {},
    emitEvent() {},
    getWorkflowDefinition: () => undefined,
    selectManualStart: () => ({ ok: false, reason: "not_found" }),
    hitl: undefined,
  });
  const deps = { ctx, logger: log, store: new Map(), runs, hitlEnabled: false } as unknown as WorkflowRouteDeps;
  registerRunsRoutes(deps);
  const handler = handlers.get(route);
  if (!handler) throw new Error(`${route} not registered`);
  return handler;
}

/** The run-detail handler. */
const runDetailHandler = () => routeHandler("GET /runs/:runId");

function call(handler: RouteHandler, runId: string, query = "", userId = "owner", isAdmin = false): Promise<Response> {
  const request = new Request(`http://localhost/ext/workflows/runs/${runId}${query}`);
  const principal: ResolvedPrincipal = {
    user: { id: userId, username: userId, roles: [], kind: "operator" },
    isAdmin,
    permissions: [],
    ability: buildAbility({ userId, isAdmin, permissions: [] }),
    sessionOrigin: "login",
  };
  setPrincipal(request, principal);
  return Promise.resolve(handler({ request, params: { runId } } as unknown as Context));
}

beforeEach(() => {
  createWorkflowTestDb();
  dagRunStore.create({
    id: "run-1",
    workflowName: "wf",
    status: "failed",
    edgeStates: {},
    stepStatuses: { a: "completed", b: "failed" },
    stepResults: { a: { text: "hello" } },
    triggerPayload: { orderId: 4711 },
    failureReason: "b exploded",
    createdByUserId: "owner",
  });
  dagRunStore.create({
    id: "run-system",
    workflowName: "wf",
    status: "completed",
    edgeStates: {},
    stepStatuses: { a: "completed" },
    stepResults: { a: "system output" },
    triggerPayload: null,
    failureReason: null,
  });
});

describe("GET /runs/:runId", () => {
  test("omits step results by default", async () => {
    const body = (await (await call(runDetailHandler(), "run-1")).json()) as {
      failureReason: string;
      steps: Record<string, unknown>[];
    };
    expect(body.failureReason).toBe("b exploded");
    expect(body.steps.every((s) => !("result" in s))).toBe(true);
    expect("triggerPayload" in body).toBe(false);
    expect("resultsHidden" in body).toBe(false);
  });

  test("adds persisted step results with include=results for the run's starter", async () => {
    const body = (await (await call(runDetailHandler(), "run-1", "?include=results")).json()) as {
      steps: { slug: string; result?: unknown }[];
    };
    const bySlug = Object.fromEntries(body.steps.map((s) => [s.slug, s]));
    expect(bySlug.a?.result).toEqual({ text: "hello" });
    expect(bySlug.b && "result" in bySlug.b).toBe(false);
  });

  test("adds the trigger payload with the results", async () => {
    const body = (await (await call(runDetailHandler(), "run-1", "?include=results")).json()) as Record<
      string,
      unknown
    >;
    expect(body.triggerPayload).toEqual({ orderId: 4711 });
    expect("resultsHidden" in body).toBe(false);
  });

  test("withholds results and payload from other users and says so", async () => {
    const body = (await (await call(runDetailHandler(), "run-1", "?include=results", "someone-else")).json()) as {
      steps: Record<string, unknown>[];
      triggerPayload?: unknown;
      resultsHidden?: boolean;
    };
    expect(body.steps.every((s) => !("result" in s))).toBe(true);
    expect("triggerPayload" in body).toBe(false);
    expect(body.resultsHidden).toBe(true);
  });

  test("withholds results of runs without a recorded starter", async () => {
    const body = (await (await call(runDetailHandler(), "run-system", "?include=results")).json()) as {
      steps: Record<string, unknown>[];
      resultsHidden?: boolean;
    };
    expect(body.steps.every((s) => !("result" in s))).toBe(true);
    expect(body.resultsHidden).toBe(true);
  });

  test("gives admins the results of other users' runs", async () => {
    const body = (await (await call(runDetailHandler(), "run-1", "?include=results", "admin", true)).json()) as {
      steps: { slug: string; result?: unknown }[];
      triggerPayload?: unknown;
    };
    expect(body.steps.find((s) => s.slug === "a")?.result).toEqual({ text: "hello" });
    expect(body.triggerPayload).toEqual({ orderId: 4711 });
  });

  test("gives admins the results of runs without a recorded starter", async () => {
    const body = (await (await call(runDetailHandler(), "run-system", "?include=results", "admin", true)).json()) as {
      steps: { slug: string; result?: unknown }[];
      triggerPayload?: unknown;
    };
    expect(body.steps.find((s) => s.slug === "a")?.result).toBe("system output");
    expect(body.triggerPayload).toBeNull();
  });

  test("answers 404 for an unknown run", async () => {
    expect((await call(runDetailHandler(), "nope")).status).toBe(404);
  });
});

describe("POST /runs/:runId/cancel", () => {
  test("fails an active run with the requesting user's name", async () => {
    dagRunStore.create({
      id: "run-active",
      workflowName: "wf",
      status: "running",
      edgeStates: {},
      stepStatuses: { a: "running" },
      stepResults: {},
      triggerPayload: null,
      failureReason: null,
    });
    const res = await call(routeHandler("POST /runs/:runId/cancel"), "run-active", "", "alice");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runId: "run-active", cancelled: true });
    expect(dagRunStore.get("run-active")).toMatchObject({ status: "failed", failureReason: "Cancelled by alice" });
  });

  test("answers 409 for a finished run and 404 for an unknown one", async () => {
    const cancel = routeHandler("POST /runs/:runId/cancel");
    expect((await call(cancel, "run-1")).status).toBe(409);
    expect((await call(cancel, "nope")).status).toBe(404);
  });
});

describe("DELETE /runs/:runId", () => {
  test("deletes a finished run", async () => {
    const res = await call(routeHandler("DELETE /runs/:runId"), "run-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ runId: "run-1", removed: [], total: 0 });
    expect(dagRunStore.get("run-1")).toBeNull();
  });

  test("answers 409 for an active run and 404 for an unknown one", async () => {
    dagRunStore.create({
      id: "run-active",
      workflowName: "wf",
      status: "waiting-signal",
      edgeStates: {},
      stepStatuses: { w: "waiting-signal" },
      stepResults: {},
      triggerPayload: null,
      failureReason: null,
    });
    const remove = routeHandler("DELETE /runs/:runId");
    expect((await call(remove, "run-active")).status).toBe(409);
    expect(dagRunStore.get("run-active")).not.toBeNull();
    expect((await call(remove, "nope")).status).toBe(404);
  });
});
