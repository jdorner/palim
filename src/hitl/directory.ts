/**
 * {@link HitlDirectory} and {@link RecipientDirectory} backed by the auth user store.
 *
 * @module
 */

import { PERMISSIONS, ROLE_ADMIN, ROLE_SYSTEM } from "@shared/auth";
import { SYSTEM_USERNAME } from "@src/auth/constants";
import type { UserRecord, UserStore } from "@src/auth/userStore";
import type { HitlDirectory } from "./hitlService";
import type { NotifiableUser, RecipientDirectory } from "./taskNotifier";
import type { TaskAssignees } from "./types";

/** The roles of a user, and whether they may answer tasks and start portal workflows. */
function abilitiesOf(store: UserStore, user: UserRecord): { roles: string[]; canAnswer: boolean; canStart: boolean } {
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

/** Whether a user is assigned (directly or by role), enabled, and may answer tasks. */
function canAnswerFor(store: UserStore, user: UserRecord, assignees: TaskAssignees): boolean {
  if (user.disabled || user.username === SYSTEM_USERNAME) return false;
  const { roles, canAnswer } = abilitiesOf(store, user);
  return canAnswer && (assignees.users.includes(user.id) || roles.some((role) => assignees.roles.includes(role)));
}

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
    anyCanAnswer(assignees) {
      return store.listUsers().some((user) => canAnswerFor(store, user, assignees));
    },
    listPeople() {
      const users = store
        .listUsers()
        .filter((user) => user.username !== SYSTEM_USERNAME)
        .map((user) => ({
          username: user.username,
          displayName: user.displayName ?? null,
          disabled: user.disabled,
          ...abilitiesOf(store, user),
        }));
      const roles = store
        .listRoles()
        .filter((role) => role.name !== ROLE_SYSTEM)
        .map((role) => ({ name: role.name, description: role.description ?? null }));
      return { users, roles };
    },
  };
}

/**
 * Creates the account lookups of the task notifier.
 *
 * @param store - The user store
 * @returns The directory
 */
export function createRecipientDirectory(store: UserStore): RecipientDirectory {
  const toRecipient = (user: UserRecord): NotifiableUser => ({
    id: user.id,
    username: user.username,
    displayName: user.displayName ?? null,
    email: user.email ?? null,
    locale: user.locale ?? null,
    notifyChannel: user.notifyChannel ?? null,
  });
  return {
    listRecipients: (assignees) =>
      store
        .listUsers()
        .filter((user) => canAnswerFor(store, user, assignees))
        .map(toRecipient),
    getRecipient(userId) {
      const user = store.getUserById(userId);
      return user ? toRecipient(user) : null;
    },
  };
}
