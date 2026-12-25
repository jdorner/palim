import { describe, expect, test } from "bun:test";
import type { Assignables } from "$shared/portal";
import { assigneeOptions, hasCompleteTemplate, hasOpenTemplate } from "./assigneeOptions";

const PEOPLE: Assignables = {
  users: [
    { username: "bob", displayName: null, roles: [], canAnswer: false, canStart: false },
    { username: "rita", displayName: "Rita R.", roles: ["reviewer"], canAnswer: true, canStart: false },
  ],
  roles: [
    { name: "empty", description: null, users: 0, canAnswer: false, canStart: false },
    { name: "reviewer", description: "Checks invoices", users: 1, canAnswer: true, canStart: false },
  ],
};

describe("assigneeOptions", () => {
  test("offers those who can act first, with display name and description", () => {
    const users = assigneeOptions(PEOPLE, "users", "canAnswer");
    expect(users.names).toEqual(["rita", "bob"]);
    expect(users.labelFor("rita")).toBe("Rita R. (rita)");
    expect(users.labelFor("bob")).toBeUndefined();
    const roles = assigneeOptions(PEOPLE, "roles", "canAnswer");
    expect(roles.names).toEqual(["reviewer", "empty"]);
    expect(roles.descriptionFor("reviewer")).toBe("Checks invoices");
    const repeated = { ...PEOPLE, roles: [{ ...PEOPLE.roles[1]!, description: "Reviewer" }] };
    expect(assigneeOptions(repeated, "roles", "canAnswer").descriptionFor("reviewer")).toBeUndefined();
  });

  test("says what is wrong with a name", () => {
    const users = assigneeOptions(PEOPLE, "users", "canAnswer");
    expect(users.warningFor("rita")).toBeUndefined();
    expect(users.warningFor("bob")).toBe("may not answer tasks");
    expect(users.warningFor("ghost")).toBe("User does not exist or is disabled");
    const roles = assigneeOptions(PEOPLE, "roles", "canStart");
    expect(roles.warningFor("reviewer")).toBe("may not start portal workflows");
    expect(roles.warningFor("empty")).toBe("nobody has this role");
    expect(roles.warningFor("ghosts")).toBe("Role does not exist");
  });

  test("checks each name of a comma-separated assignee entry, but not of a portal role", () => {
    expect(assigneeOptions(PEOPLE, "users", "canAnswer").warningFor("rita, ghost")).toBe(
      "ghost: User does not exist or is disabled",
    );
    expect(assigneeOptions(PEOPLE, "roles", "canStart").warningFor("reviewer, empty")).toBe("Role does not exist");
  });

  test("does not judge templates, nor anything while the people are unknown", () => {
    expect(assigneeOptions(PEOPLE, "users", "canAnswer").warningFor("{{var.REVIEWER}}")).toBeUndefined();
    const unknown = assigneeOptions(null, "users", "canAnswer");
    expect(unknown.names).toEqual([]);
    expect(unknown.warningFor("ghost")).toBeUndefined();
  });
});

test("tells a finished template from one being typed", () => {
  expect([hasOpenTemplate("{{var."), hasCompleteTemplate("{{var.")]).toEqual([true, false]);
  expect([hasOpenTemplate("{{var.X}}"), hasCompleteTemplate("{{var.X}}")]).toEqual([false, true]);
  expect([hasOpenTemplate("rita"), hasCompleteTemplate("rita")]).toEqual([false, false]);
});
