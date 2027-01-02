import { describe, expect, test } from "bun:test";
import { BUILT_IN_ROLES, PERMISSIONS, type PermissionSet, ROLE_USER } from "@shared/auth";
import { buildAbility } from "@src/auth";
import { authorizeRequest } from "./authorize";

/** Admin ability (manage all). */
const adminAbility = buildAbility({ userId: "admin", isAdmin: true, permissions: [] });
/** A chat-only user's ability (chat + read-only elsewhere). */
const userAbility = buildAbility({
  userId: "u1",
  isAdmin: false,
  permissions: [PERMISSIONS.CHAT_WRITE],
});

/** The real built-in "user" role, so these tests track the seeded permissions. */
const builtInUserAbility = buildAbility({
  userId: "u1",
  isAdmin: false,
  permissions: BUILT_IN_ROLES[ROLE_USER]?.permissions as PermissionSet,
});

/** A principal with no permissions at all. */
const noPermissionAbility = buildAbility({ userId: "u3", isAdmin: false, permissions: [] });

describe("authorizeRequest", () => {
  test("allows reads that match no rule", () => {
    expect(authorizeRequest("GET", "/api/sessions/abc/messages", noPermissionAbility)).toEqual({
      allowed: true,
      source: "read",
    });
  });

  test("allows self-service writes to any principal; the handlers check ownership", () => {
    for (const [method, path] of [
      ["POST", "/api/auth/logout"],
      ["PUT", "/api/auth/me/locale"],
      ["POST", "/api/chat"],
      ["PATCH", "/api/sessions/s1"],
      ["DELETE", "/api/sessions/s1"],
      ["DELETE", "/api/sessions/s1/messages"],
    ] as const) {
      expect(authorizeRequest(method, path, noPermissionAbility)).toEqual({ allowed: true, source: "selfService" });
    }
  });

  test("unclassified /api writes are admin-only", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(authorizeRequest(method, "/api/something-new", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest(method, "/api/something-new", adminAbility).allowed).toBe(true);
    }
    // A method a self-service entry doesn't list is unclassified too.
    expect(authorizeRequest("DELETE", "/api/chat", builtInUserAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/something-new", builtInUserAbility)).toEqual({
      allowed: false,
      requiredAction: "manage",
      requiredSubject: "all",
      source: "fallback",
    });
  });

  test("ignores trailing slashes, which the router ignores too", () => {
    expect(authorizeRequest("POST", "/api/jobs/j1/cancel/", noPermissionAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/jobs/j1/retry//", userAbility).allowed).toBe(false);
    expect(authorizeRequest("DELETE", "/api/jobs/j1/", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/queues/clean/", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/queues/clean/", userAbility).requiredSubject).toBe("Job");
    expect(authorizeRequest("GET", "/api/users/", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/ext/workflows/run/wf/", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/chat/", noPermissionAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/", noPermissionAbility).allowed).toBe(true);
  });

  test("admin is allowed everywhere in the table", () => {
    expect(authorizeRequest("POST", "/api/users", adminAbility).allowed).toBe(true);
    expect(authorizeRequest("PUT", "/api/secrets", adminAbility).allowed).toBe(true);
    expect(authorizeRequest("PUT", "/api/models/selected", adminAbility).allowed).toBe(true);
    expect(authorizeRequest("PATCH", "/api/roles/r1/permissions", adminAbility).allowed).toBe(true);
  });

  test("allows every read to any principal, except user administration", () => {
    expect(authorizeRequest("GET", "/api/secrets", userAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/api/secrets/audit", userAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/api/variables", userAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/api/extensions/telegram/secrets", userAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/ext/workflows/runs", userAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/ext/some-plugin/anything", userAbility).allowed).toBe(true);
    expect(authorizeRequest("HEAD", "/api/variables", userAbility).allowed).toBe(true);
    expect(authorizeRequest("GET", "/api/roles", userAbility).allowed).toBe(false);
    expect(authorizeRequest("HEAD", "/api/users", userAbility).allowed).toBe(false);
  });

  test("denies user management to non-admins", () => {
    expect(authorizeRequest("GET", "/api/users", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/users", userAbility).allowed).toBe(false);
    expect(authorizeRequest("PUT", "/api/roles/r1/permissions", userAbility).allowed).toBe(false);
  });

  test("denies secret and variable writes to a user without write permissions", () => {
    expect(authorizeRequest("PUT", "/api/secrets", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/secrets", userAbility).allowed).toBe(false);
    expect(authorizeRequest("DELETE", "/api/variables/X", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/variables", userAbility).allowed).toBe(false);
    expect(authorizeRequest("PUT", "/api/extensions/telegram/secrets", userAbility).allowed).toBe(false);
  });

  test("denies model changes to a read-only user", () => {
    expect(authorizeRequest("PUT", "/api/models/selected", userAbility).allowed).toBe(false);
    expect(authorizeRequest("PUT", "/api/models/intents/vision", userAbility).allowed).toBe(false);
    expect(authorizeRequest("DELETE", "/api/models/intents/vision", userAbility).allowed).toBe(false);
    expect(authorizeRequest("DELETE", "/api/models/intents/vision", userAbility).requiredSubject).toBe("Model");
  });

  test("job control requires jobs:write", () => {
    expect(authorizeRequest("POST", "/api/jobs/j1/retry", userAbility).allowed).toBe(false);
    expect(authorizeRequest("DELETE", "/api/jobs/j1", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/queues/clean", userAbility).allowed).toBe(false);
    expect(authorizeRequest("POST", "/api/jobs/j1/cancel", builtInUserAbility).allowed).toBe(true);
    expect(authorizeRequest("DELETE", "/api/jobs/j1", builtInUserAbility).allowed).toBe(true);
    expect(authorizeRequest("POST", "/api/queues/clean", builtInUserAbility).allowed).toBe(true);
  });

  test("cancelling a job is open to chat:write too; the handler limits it to own chat jobs", () => {
    expect(authorizeRequest("POST", "/api/jobs/j1/cancel", userAbility).allowed).toBe(true);
    expect(authorizeRequest("POST", "/api/jobs/j1/cancel", noPermissionAbility).allowed).toBe(false);
  });

  test("denies extension enable/disable to a read-only user", () => {
    expect(authorizeRequest("PUT", "/api/extensions/telegram", userAbility).allowed).toBe(false);
  });

  test("reports the required action/subject for diagnostics", () => {
    const decision = authorizeRequest("POST", "/api/users", userAbility);
    expect(decision.requiredAction).toBe("manage");
    expect(decision.requiredSubject).toBe("User");
  });

  describe("extension routes", () => {
    test("built-in user cannot register, edit, sync, or call MCP servers", () => {
      expect(authorizeRequest("POST", "/ext/mcp/servers", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("PUT", "/ext/mcp/servers/x", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("DELETE", "/ext/mcp/servers/x", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/mcp/servers/x/sync", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/mcp/servers/x/call", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/mcp/import", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("GET", "/ext/mcp/servers", builtInUserAbility).allowed).toBe(true);
    });

    test("curl --connection needs chat:write, which users and the system principal have", () => {
      const path = "/ext/web-fetch/connection-request";
      const system = buildAbility({ userId: "sys", isAdmin: false, permissions: [PERMISSIONS.CHAT_WRITE] });
      expect(authorizeRequest("POST", path, builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", path, system).allowed).toBe(true);
      const readOnly = buildAbility({ userId: "ro", isAdmin: false, permissions: [] });
      expect(authorizeRequest("POST", path, readOnly).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/web-fetch/other", builtInUserAbility).allowed).toBe(false);
    });

    test("built-in user can read but not edit or delete workflow definitions", () => {
      expect(authorizeRequest("GET", "/ext/workflows", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("GET", "/ext/workflows/wf", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/workflows/meta/validate", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("PUT", "/ext/workflows/wf", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("DELETE", "/ext/workflows/wf", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("PATCH", "/ext/workflows/wf/group", builtInUserAbility).allowed).toBe(false);
    });

    test("workflows:manage grants definition edits", () => {
      const ability = buildAbility({ userId: "u2", isAdmin: false, permissions: [PERMISSIONS.WORKFLOWS_MANAGE] });
      expect(authorizeRequest("PUT", "/ext/workflows/wf", ability).allowed).toBe(true);
      expect(authorizeRequest("DELETE", "/ext/workflows/wf", ability).allowed).toBe(true);
      expect(authorizeRequest("PATCH", "/ext/workflows/wf/group", ability).allowed).toBe(true);
    });

    test("deciding what a workflow does on its own needs a person's login, running and grouping it does not", () => {
      const ability = buildAbility({ userId: "u2", isAdmin: true, permissions: [] });
      const needsLogin = (method: string, path: string) =>
        authorizeRequest(method, `/ext/workflows/${path}`, ability).requiresLogin === true;
      for (const [method, path] of [
        ["PUT", "wf"],
        ["DELETE", "wf"],
        ["POST", "wf/approve"],
        ["POST", "wf/discard"],
        ["POST", "wf/restore"],
        ["PATCH", "wf/auto-start"],
      ] as const) {
        expect([method, path, needsLogin(method, path)]).toEqual([method, path, true]);
      }
      for (const [method, path] of [
        ["POST", "run/wf"],
        ["POST", "meta/validate"],
        ["PATCH", "wf/group"],
        ["DELETE", "runs/r1"],
        ["GET", "wf"],
      ] as const) {
        expect([method, path, needsLogin(method, path)]).toEqual([method, path, false]);
      }
    });

    test("listing assignees names users, so it needs workflows:manage although it is a read", () => {
      const path = "/ext/workflows/meta/assignees";
      const manager = buildAbility({ userId: "u2", isAdmin: false, permissions: [PERMISSIONS.WORKFLOWS_MANAGE] });
      for (const method of ["GET", "HEAD"]) {
        expect(authorizeRequest(method, path, builtInUserAbility).allowed).toBe(false);
        expect(authorizeRequest(method, `${path}/`, builtInUserAbility).allowed).toBe(false);
        expect(authorizeRequest(method, path, manager).allowed).toBe(true);
      }
      expect(authorizeRequest("GET", "/ext/workflows/meta/connections", builtInUserAbility).allowed).toBe(true);
    });

    test("built-in user can start and modify any run", () => {
      expect(authorizeRequest("POST", "/ext/workflows/run/wf", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/workflows/runs/r1/rerun", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/workflows/runs/r1/cancel", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("GET", "/ext/workflows/runs", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("GET", "/ext/workflows/runs/r1/logs", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/workflows/runs/r1/steps/wait/signal", builtInUserAbility).allowed).toBe(
        true,
      );
      expect(authorizeRequest("POST", "/ext/workflows/signals/s1", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("DELETE", "/ext/workflows/runs/r1", builtInUserAbility).allowed).toBe(true);
    });

    test("a user without workflows:write cannot start, cancel, or delete runs", () => {
      expect(authorizeRequest("POST", "/ext/workflows/run/wf", userAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/workflows/runs/r1/rerun", userAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/workflows/runs/r1/cancel", userAbility).allowed).toBe(false);
      expect(authorizeRequest("DELETE", "/ext/workflows/runs/r1", userAbility).allowed).toBe(false);
    });

    test("a user without workflows:write cannot deliver signals", () => {
      expect(authorizeRequest("POST", "/ext/workflows/runs/r1/steps/wait/signal", userAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/workflows/signals/s1", userAbility).allowed).toBe(false);
    });

    test("built-in user can manage any trigger", () => {
      expect(authorizeRequest("POST", "/ext/scheduler/schedules", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/scheduler/schedules/s1/trigger", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("PUT", "/ext/webhooks/hook", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("DELETE", "/ext/filewatcher/w", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/webhooks", userAbility).allowed).toBe(false);
    });

    test("data table writes need datatables:write; reads are open", () => {
      expect(authorizeRequest("GET", "/ext/datatables/tables/t/rows", userAbility).allowed).toBe(true);
      expect(authorizeRequest("GET", "/ext/datatables/tables/t/export", userAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/datatables/tables", userAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/datatables/tables/t/rows", userAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/datatables/import", userAbility).allowed).toBe(false);
      expect(authorizeRequest("PUT", "/ext/datatables/tables/t", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("DELETE", "/ext/datatables/tables/t", builtInUserAbility).allowed).toBe(true);
      expect(authorizeRequest("POST", "/ext/datatables/tables/t/truncate", builtInUserAbility).allowed).toBe(true);
      const decision = authorizeRequest("POST", "/ext/datatables/tables", userAbility);
      expect(decision.requiredSubject).toBe("DataTable");
    });

    test("unlisted extension writes are admin-only", () => {
      expect(authorizeRequest("POST", "/ext/some-plugin/anything", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/ext-installer/approve/x", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/wiki/reindex", builtInUserAbility).allowed).toBe(false);
      expect(authorizeRequest("POST", "/ext/some-plugin/anything", adminAbility).allowed).toBe(true);
      const decision = authorizeRequest("POST", "/ext/some-plugin/anything", builtInUserAbility);
      expect(decision.requiredAction).toBe("manage");
      expect(decision.requiredSubject).toBe("Extension");
    });
  });
});
