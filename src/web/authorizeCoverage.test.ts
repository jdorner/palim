/**
 * Guards the fail-closed authorization table against drift: every write route
 * the web server registers must be classified, either by a rule or as a
 * self-service write. An unclassified route would be admin-only, so a new
 * route meant for regular users fails here until it is added to the table.
 */

import { describe, expect, test } from "bun:test";
import { buildAbility } from "@src/auth";
import { authorizeRequest } from "./authorize";
import { createWebServer } from "./server";

/** Mutating HTTP methods. */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Routes that never reach the table: login is public, and `/ext/*` is the
 * extension mount whose own routes `authorize.test.ts` covers.
 */
const NOT_IN_TABLE = new Set(["POST /api/auth/login", "POST /ext/*", "PUT /ext/*", "PATCH /ext/*", "DELETE /ext/*"]);

/** A queue stub with just enough surface for the server's queue monitor. */
const queue = {
  name: "stub",
  onEvent() {},
  getAllJobs: async () => [],
  getWaiting: async () => [],
  getActive: async () => [],
} as never;

describe("authorization table coverage", () => {
  test("every /api write route matches a rule or is a self-service write", async () => {
    const { app } = await createWebServer({ agentQueue: queue, chatQueue: queue, getRegistry: () => undefined });
    const ability = buildAbility({ userId: "u1", isAdmin: false, permissions: [] });

    const writes = app.routes
      .filter((route) => WRITE_METHODS.has(route.method) && !NOT_IN_TABLE.has(`${route.method} ${route.path}`))
      .map((route) => ({ method: route.method, path: route.path.replace(/:[^/]+/g, "x") }));

    const unclassified = writes
      .filter(({ method, path }) => authorizeRequest(method, path, ability).source === "fallback")
      .map(({ method, path }) => `${method} ${path}`);

    // Sanity check that the route list was read at all.
    expect(writes.length).toBeGreaterThan(30);
    expect(unclassified).toEqual([]);
  });
});
