import { describe, expect, test } from "bun:test";
import type { Permission } from "@shared/auth";
import type { ResolvedPrincipal } from "@src/auth";
import { buildAbility } from "@src/auth";
import { setPrincipal } from "./auth";
import { requestHasPermission, requestIsAdmin, requestUserId, requestUsername } from "./triggerOwnership";

describe("triggerOwnership", () => {
  /** Builds a request with a principal (built from the given identity) attached. */
  function reqWith(userId: string, isAdmin: boolean, permissions: string[], username = userId): Request {
    const principal: ResolvedPrincipal = {
      user: { id: userId, username, roles: [], kind: "operator" },
      isAdmin,
      permissions: permissions as Permission[],
      ability: buildAbility({ userId, isAdmin, permissions: permissions as Permission[] }),
      sessionOrigin: "login",
    };
    const request = new Request("http://localhost/ext/webhooks/x");
    setPrincipal(request, principal);
    return request;
  }

  test("requestUserId returns the principal's user id", () => {
    const request = reqWith("u1", false, ["triggers:write"]);
    expect(requestUserId(request)).toBe("u1");
  });

  test("requestUserId is undefined for an unauthenticated request", () => {
    expect(requestUserId(new Request("http://localhost/x"))).toBeUndefined();
  });

  test("requestUsername returns the principal's username", () => {
    const request = reqWith("u1", false, [], "alice");
    expect(requestUsername(request)).toBe("alice");
  });

  test("requestUsername is undefined for an unauthenticated request", () => {
    expect(requestUsername(new Request("http://localhost/x"))).toBeUndefined();
  });

  test("requestIsAdmin reflects the principal's admin role", () => {
    expect(requestIsAdmin(reqWith("u1", true, []))).toBe(true);
    expect(requestIsAdmin(reqWith("u2", false, ["triggers:write"]))).toBe(false);
  });

  test("requestHasPermission checks the permission, and admins hold all", () => {
    expect(requestHasPermission(reqWith("u1", true, []), "workflows:manage")).toBe(true);
    expect(requestHasPermission(reqWith("u2", false, ["workflows:manage"]), "workflows:manage")).toBe(true);
    expect(requestHasPermission(reqWith("u3", false, ["workflows:write"]), "workflows:manage")).toBe(false);
    expect(requestHasPermission(new Request("http://localhost/x"), "workflows:manage")).toBe(false);
  });

  test("requestIsAdmin is false for an unauthenticated request", () => {
    expect(requestIsAdmin(new Request("http://localhost/x"))).toBe(false);
  });
});
