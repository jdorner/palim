/**
 * Tests that decisions about what a workflow does on its own, and answers to
 * human tasks, need a person's login: the agent and workflow steps work with tokens of the same user, which
 * must not be enough.
 */

import { describe, expect, test } from "bun:test";
import { buildAbility, type ResolvedPrincipal } from "@src/auth";
import { authCheck } from "./server";

/** The status the check answers with, or null when it lets the request pass. */
function check(method: string, path: string, sessionOrigin: ResolvedPrincipal["sessionOrigin"]): number | null {
  const principal: ResolvedPrincipal = {
    user: { id: "u1", username: "admin", roles: [], kind: "operator" },
    isAdmin: true,
    permissions: [],
    ability: buildAbility({ userId: "u1", isAdmin: true, permissions: [] }),
    sessionOrigin,
  };
  const request = new Request(`http://localhost${path}`, { method, headers: { Authorization: "Bearer token" } });
  const result = authCheck({ request, status: (code: number) => code }, { resolveToken: () => principal } as never);
  return (result as number | undefined) ?? null;
}

const DECISIONS = [
  ["PUT", "/ext/workflows/report"],
  ["DELETE", "/ext/workflows/report"],
  ["POST", "/ext/workflows/report/approve"],
  ["POST", "/ext/workflows/report/discard"],
  ["PATCH", "/ext/workflows/report/auto-start"],
  ["POST", "/api/portal/tasks/t1/complete"],
  ["POST", "/api/portal/tasks/t1/cancel"],
  ["PATCH", "/api/portal/tasks/t1/assignees"],
  ["POST", "/api/portal/tasks/t1/uploads"],
] as const;

describe("decisions of a person", () => {
  test.each([...DECISIONS])("%s %s is refused for a minted token, even an admin's", (method, path) => {
    expect(check(method, path, "internal")).toBe(403);
    expect(check(method, path, "login")).toBeNull();
  });

  test("the agent may still run a workflow", () => {
    expect(check("POST", "/ext/workflows/run/report", "internal")).toBeNull();
  });
});
