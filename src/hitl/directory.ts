/**
 * {@link HitlDirectory} backed by the auth user store.
 *
 * @module
 */

import { PERMISSIONS, ROLE_ADMIN, ROLE_SYSTEM } from "@shared/auth";
import { SYSTEM_USERNAME } from "@src/auth/constants";
import type { UserStore } from "@src/auth/userStore";
import type { HitlDirectory } from "./hitlService";

/**
 * Creates a directory that resolves users and roles from the user store. The
 * built-in system account and role cannot be assigned tasks.
 *
 * @param store - The user store
 * @returns The directory
 */
export function createUserDirectory(store: UserStore): HitlDirectory {
  return {
    findUserIdByUsername(username) {
      if (username === SYSTEM_USERNAME) return null;
      return store.getUserByUsername(username)?.id ?? null;
    },
    roleExists(name) {
      return name !== ROLE_SYSTEM && store.getRoleByName(name) !== undefined;
    },
    describeUser(id) {
      const user = store.getUserById(id);
      return user ? { id: user.id, username: user.username, displayName: user.displayName ?? null } : null;
    },
    listPeople() {
      const users = store
        .listUsers()
        .filter((user) => user.username !== SYSTEM_USERNAME)
        .map((user) => {
          const roles = store.getUserRoleNames(user.id);
          const permissions = store.getEffectivePermissions(user.id);
          const isAdmin = roles.includes(ROLE_ADMIN);
          const may = (...anyOf: (typeof permissions)[number][]) =>
            !user.disabled && (isAdmin || anyOf.some((permission) => permissions.includes(permission)));
          return {
            username: user.username,
            displayName: user.displayName ?? null,
            roles,
            disabled: user.disabled,
            canAnswer: may(PERMISSIONS.HITL_RESPOND, PERMISSIONS.HITL_MANAGE),
            canStart: may(PERMISSIONS.PORTAL_START),
          };
        });
      const roles = store
        .listRoles()
        .filter((role) => role.name !== ROLE_SYSTEM)
        .map((role) => ({ name: role.name, description: role.description ?? null }));
      return { users, roles };
    },
  };
}
