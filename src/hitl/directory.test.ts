import { beforeEach, describe, expect, test } from "bun:test";
import { PERMISSIONS, ROLE_ADMIN, ROLE_SYSTEM } from "@shared/auth";
import { SYSTEM_USERNAME } from "@src/auth/constants";
import { createTestDb } from "@src/auth/testDb";
import { UserStore } from "@src/auth/userStore";
import { createUserDirectory } from "./directory";

let store: UserStore;

/** Creates a user holding the given roles. */
function addUser(username: string, roleIds: string[], displayName?: string) {
  const user = store.createUser({ username, passwordHash: "x", displayName });
  store.setUserRoles(user.id, roleIds);
  return user;
}

beforeEach(() => {
  store = new UserStore(createTestDb().db as never);
});

describe("listPeople", () => {
  test("tells who may answer tasks and start portal workflows", () => {
    const reviewer = store.createRole("reviewer", "Checks invoices");
    store.setRolePermissions(reviewer.id, [PERMISSIONS.HITL_RESPOND]);
    const manager = store.createRole("manager");
    store.setRolePermissions(manager.id, [PERMISSIONS.HITL_MANAGE]);
    const uploader = store.createRole("uploader");
    store.setRolePermissions(uploader.id, [PERMISSIONS.PORTAL_START]);
    const admin = store.createRole(ROLE_ADMIN);
    addUser("rita", [reviewer.id, uploader.id], "Rita R.");
    addUser("max", [manager.id]);
    addUser("root", [admin.id]);
    addUser("guest", []);

    const { users, roles } = createUserDirectory(store).listPeople();
    const byName = Object.fromEntries(users.map((u) => [u.username, u]));
    expect(byName.rita).toEqual({
      username: "rita",
      displayName: "Rita R.",
      roles: expect.arrayContaining(["reviewer", "uploader"]),
      disabled: false,
      canAnswer: true,
      canStart: true,
    });
    expect(byName.max).toMatchObject({ displayName: null, canAnswer: true, canStart: false });
    expect(byName.root).toMatchObject({ canAnswer: true, canStart: true });
    expect(byName.guest).toMatchObject({ canAnswer: false, canStart: false });
    expect(roles).toContainEqual({ name: "reviewer", description: "Checks invoices" });
  });

  test("a disabled admin can do nothing", () => {
    const admin = store.createRole(ROLE_ADMIN);
    store.setUserDisabled(addUser("gone", [admin.id]).id, true);
    expect(createUserDirectory(store).listPeople().users).toMatchObject([
      { username: "gone", disabled: true, canAnswer: false, canStart: false },
    ]);
  });

  test("leaves out the system account and role", () => {
    addUser(SYSTEM_USERNAME, [store.createRole(ROLE_SYSTEM).id]);
    expect(createUserDirectory(store).listPeople()).toEqual({ users: [], roles: [] });
  });
});

describe("anyCanAnswer", () => {
  test("one able assignee is enough, directly or through a role", () => {
    const reviewer = store.createRole("reviewer");
    store.setRolePermissions(reviewer.id, [PERMISSIONS.HITL_RESPOND]);
    store.createRole("empty");
    const rita = addUser("rita", [reviewer.id]);
    const guest = addUser("guest", []);
    const { anyCanAnswer } = createUserDirectory(store);

    expect(anyCanAnswer({ users: [guest.id, rita.id], roles: [] })).toBe(true);
    expect(anyCanAnswer({ users: [guest.id], roles: ["reviewer"] })).toBe(true);
    expect(anyCanAnswer({ users: [guest.id, "deleted"], roles: ["empty", "gone"] })).toBe(false);
  });

  test("follows accounts and permissions that change while a task is open", () => {
    const reviewer = store.createRole("reviewer");
    store.setRolePermissions(reviewer.id, [PERMISSIONS.HITL_RESPOND]);
    const rita = addUser("rita", [reviewer.id]);
    const { anyCanAnswer } = createUserDirectory(store);
    const byUser = { users: [rita.id], roles: [] };
    const byRole = { users: [], roles: ["reviewer"] };

    store.setUserDisabled(rita.id, true);
    expect([anyCanAnswer(byUser), anyCanAnswer(byRole)]).toEqual([false, false]);
    store.setUserDisabled(rita.id, false);
    expect([anyCanAnswer(byUser), anyCanAnswer(byRole)]).toEqual([true, true]);
    store.setRolePermissions(reviewer.id, []);
    expect([anyCanAnswer(byUser), anyCanAnswer(byRole)]).toEqual([false, false]);
  });

  test("the system account does not count", () => {
    const admin = store.createRole(ROLE_ADMIN);
    const system = addUser(SYSTEM_USERNAME, [admin.id]);
    expect(createUserDirectory(store).anyCanAnswer({ users: [system.id], roles: [] })).toBe(false);
  });
});
