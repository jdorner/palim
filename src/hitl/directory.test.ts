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
