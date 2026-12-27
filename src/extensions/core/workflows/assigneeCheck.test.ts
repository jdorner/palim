import { describe, expect, test } from "bun:test";
import type { ExtensionContext, HitlPeople, HitlPerson, RouteHandler } from "@ext/types";
import { getAssigneeWarnings, listAssignable } from "./assigneeCheck";
import { registerMetaRoutes } from "./routes/meta";
import type { WorkflowRouteDeps } from "./routes/types";
import type { DagWorkflowDefinition } from "./schemas";
import { createWorkflowAnalyzer } from "./workflowAnalysis";

/** A user who may answer tasks, with overrides. */
function person(username: string, overrides: Partial<HitlPerson> = {}): HitlPerson {
  return { username, displayName: null, roles: [], disabled: false, canAnswer: true, canStart: false, ...overrides };
}

const PEOPLE: HitlPeople = {
  users: [
    person("rita", { roles: ["accounting"], displayName: "Rita R." }),
    person("gone", { roles: ["former"], disabled: true, canAnswer: false }),
    person("guest", { roles: ["viewer"], canAnswer: false }),
    person("anna", { roles: ["uploader"], canAnswer: false, canStart: true }),
  ],
  roles: ["viewer", "uploader", "former", "empty", "accounting"].map((name) => ({ name, description: null })),
};

/** A workflow with one human task and the given trigger. */
function wf(
  assignees: { users?: string[]; roles?: string[] },
  trigger: unknown = { type: "manual" },
): DagWorkflowDefinition {
  return {
    name: "approval",
    trigger,
    steps: { review: { type: "humanTask", title: "Check", assignees } },
    edges: [],
  } as unknown as DagWorkflowDefinition;
}

/** The warnings as `slug.field: message`. */
function warningsOf(definition: DagWorkflowDefinition): string[] {
  return getAssigneeWarnings(definition, () => PEOPLE).map((w) => `${w.stepSlug}.${w.field}: ${w.message}`);
}

describe("getAssigneeWarnings", () => {
  test("accepts users and roles who can answer", () => {
    expect(warningsOf(wf({ users: ["rita"], roles: ["accounting"] }))).toEqual([]);
  });

  test("reports users who do not exist, are disabled, or may not answer", () => {
    expect(warningsOf(wf({ users: ["nobody", "gone", "guest"] }))).toEqual([
      'review.assignees.users: User "nobody" does not exist',
      'review.assignees.users: User "gone" is disabled and cannot answer the task',
      'review.assignees.users: User "guest" may not answer tasks (permission hitl:respond)',
    ]);
  });

  test("reports roles that do not exist, that no enabled user has, or whose holders may not answer", () => {
    expect(warningsOf(wf({ roles: ["acounting", "empty", "former", "viewer"] }))).toEqual([
      'review.assignees.roles: Role "acounting" does not exist',
      'review.assignees.roles: Nobody has the role "empty" (assign it on the Users page)',
      'review.assignees.roles: Nobody has the role "former" (assign it on the Users page)',
      'review.assignees.roles: Nobody with the role "viewer" may answer tasks (permission hitl:respond)',
    ]);
  });

  test("splits comma-separated entries and skips templates", () => {
    expect(warningsOf(wf({ users: ["rita, nobody", "{{trigger.payload.submittedBy.username}}"] }))).toEqual([
      'review.assignees.users: User "nobody" does not exist',
    ]);
  });

  test("checks the roles of a portal trigger for the right to start", () => {
    const trigger = { type: "portal", portal: { roles: ["uploader", "accounting", "nope"] } };
    expect(warningsOf(wf({ users: ["rita"] }, trigger))).toEqual([
      '__trigger__.portal.roles: Nobody with the role "accounting" may start portal workflows (permission portal:start)',
      '__trigger__.portal.roles: Role "nope" does not exist',
    ]);
  });

  test("does not read the users of a workflow that names nobody", () => {
    const definition = { ...wf({}), steps: { a: { type: "agent", prompt: "hi" } } } as unknown as DagWorkflowDefinition;
    const listPeople = () => {
      throw new Error("must not be called");
    };
    expect(getAssigneeWarnings(definition, listPeople)).toEqual([]);
  });
});

test("listAssignable leaves out disabled users and counts who holds a role", () => {
  const { users, roles } = listAssignable(PEOPLE);
  expect(users.map((u) => u.username)).toEqual(["anna", "guest", "rita"]);
  expect(users[0]).not.toHaveProperty("disabled");
  expect(roles).toEqual([
    { name: "accounting", description: null, users: 1, canAnswer: true, canStart: false },
    { name: "empty", description: null, users: 0, canAnswer: false, canStart: false },
    { name: "former", description: null, users: 0, canAnswer: false, canStart: false },
    { name: "uploader", description: null, users: 1, canAnswer: false, canStart: true },
    { name: "viewer", description: null, users: 1, canAnswer: false, canStart: false },
  ]);
});

describe("wiring", () => {
  /** An extension context with or without human tasks, recording its routes. */
  function context(hitl: boolean) {
    const routes = new Map<string, RouteHandler>();
    const ctx = {
      tools: { names: () => [] },
      skills: { names: () => [] },
      stepTypes: { get: () => undefined, list: () => [] },
      triggerTypes: { get: () => undefined, list: () => [] },
      routes: { register: (method: string, path: string, h: RouteHandler) => routes.set(`${method} ${path}`, h) },
      internal: hitl ? { hitl: { listPeople: () => PEOPLE, notificationChannels: () => ["E-Mail"] } } : {},
    } as unknown as ExtensionContext;
    return { ctx, routes };
  }
  const refs = { webhook: null, schedule: null, filewatcher: null };

  test("the analyzer reports assignees only while human tasks are enabled", async () => {
    const messages = async (hitl: boolean) =>
      (await createWorkflowAnalyzer(context(hitl).ctx)(wf({ users: ["nobody"] }), refs)).warnings.map((w) => w.message);
    expect(await messages(true)).toContain('User "nobody" does not exist');
    expect(await messages(false)).not.toContain('User "nobody" does not exist');
  });

  test("GET /meta/assignees lists them, and answers 404 without human tasks", async () => {
    const call = async (hitl: boolean) => {
      const { ctx, routes } = context(hitl);
      registerMetaRoutes({ ctx, store: new Map() } as unknown as WorkflowRouteDeps);
      return (await routes.get("GET /meta/assignees")!({} as never)) as Response;
    };
    const listed = await call(true);
    expect(await listed.json()).toEqual({ ...listAssignable(PEOPLE), notificationChannels: ["E-Mail"] });
    expect((await call(false)).status).toBe(404);
  });
});
