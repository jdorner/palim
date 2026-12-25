/**
 * {@link HitlDirectory} backed by the auth user store.
 *
 * @module
 */

import { PERMISSIONS, ROLE_ADMIN, ROLE_SYSTEM } from "@shared/auth";
import { SYSTEM_USERNAME } from "@src/auth/constants";
import type { UserRecord, UserStore } from "@src/auth/userStore";
import type { HitlDirectory } from "./hitlService";

/**
 * Creates a directory that resolves users and roles from the user store. The
 * built-in system account and role cannot be assigned tasks.
 *
 * @param store - The user store
 * @returns The directory
 */
export function createUserDirectory(store: UserStore): HitlDirectory {
  /** The roles of a user, and whether they may answer tasks and start portal workflows. */
  function abilitiesOf(user: UserRecord): { roles: string[]; canAnswer: boolean; canStart: boolean } {
    const roles = store.getUserRoleNames(user.id);
    const permissions = store.getEffectivePermissions(user.id);
    const isAdmin = roles.includes(ROLE_ADMIN);
    const may = (...anyOf: (typeof permissions)[number][]) =>
      !user.disabled && (isAdmin || anyOf.some((permission) => permissions.includes(permission)));
    return {
      roles,
      canAnswer: may(PERMISSIONS.HITL_RESPOND, PERMISSIONS.HITL_MANAGE),
      canStart: may(PERMISSIONS.PORTAL_START),
    };
  }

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
    anyCanAnswer(assignees) {
      return store.listUsers().some((user) => {
        if (user.disabled || user.username === SYSTEM_USERNAME) return false;
        const { roles, canAnswer } = abilitiesOf(user);
        return canAnswer && (assignees.users.includes(user.id) || roles.some((role) => assignees.roles.includes(role)));
      });
    },
    listPeople() {
      const users = store
        .listUsers()
        .filter((user) => user.username !== SYSTEM_USERNAME)
        .map((user) => ({
          username: user.username,
          displayName: user.displayName ?? null,
          disabled: user.disabled,
          ...abilitiesOf(user),
        }));
      const roles = store
        .listRoles()
        .filter((role) => role.name !== ROLE_SYSTEM)
        .map((role) => ({ name: role.name, description: role.description ?? null }));
      return { users, roles };
    },
  };
}
