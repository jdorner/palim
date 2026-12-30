/**
 * Implementation of `ctx.internal.identity` on top of the user store and the
 * process-wide identity minter. One instance per extension, so minted tokens
 * are logged with the extension's name and owner counters live in that
 * extension's namespace.
 *
 * @module
 */

import { isReservedRole, ROLE_ADMIN } from "@shared/auth";
import { registerTriggerOwnerCounter } from "@src/web/triggerOwnership";
import { isBuiltInAccount } from "./constants";
import { mintIdentityToken } from "./identityMinter";
import type { IdentityApi } from "./identityTypes";
import type { UserRecord } from "./userStore";

/** Default lifetime of a token minted through {@link IdentityApi.mintToken} (1 hour). */
const DEFAULT_TTL_MS = 60 * 60 * 1000;

/** The user lookups the identity API needs (structurally satisfied by `UserStore`). */
export interface IdentityUserLookup {
  /** Looks up a user by username. */
  getUserByUsername(username: string): UserRecord | undefined;
  /** Looks up a user by id. */
  getUserById(id: string): UserRecord | undefined;
  /** Lists all users. */
  listUsers(): UserRecord[];
  /** Names of the roles assigned to a user. */
  getUserRoleNames(userId: string): string[];
}

/** Options of {@link createIdentityApi}. */
export interface IdentityApiOptions {
  /** The extension the API is handed to (used in logs and owner-counter keys). */
  extensionName: string;
  /** Receives one line per newly minted token (audit trail; reused tokens are not logged). */
  log: (message: string) => void;
  /** Token minter (defaults to the process-wide {@link mintIdentityToken}). */
  mint?: (userId: string, ttlMs?: number) => string | null;
}

/**
 * Creates the identity API handed to one extension.
 *
 * Only enabled, non-privileged operator accounts are usable: portal accounts,
 * the built-in accounts, and accounts holding the `admin` role are neither
 * listed nor minted for.
 *
 * @param users - User lookups (the core `UserStore`)
 * @param options - Extension name, audit log sink, and minter
 * @returns The {@link IdentityApi}
 */
export function createIdentityApi(users: IdentityUserLookup, options: IdentityApiOptions): IdentityApi {
  const { extensionName, log, mint = mintIdentityToken } = options;
  /**
   * Last token logged per user id. The minter hands out its cached token while
   * enough lifetime remains, so callers minting per request (an MCP client sends
   * several per connection) would otherwise log the same token over and over.
   */
  const lastLogged = new Map<string, string>();

  const isUsable = (user: UserRecord | undefined): user is UserRecord =>
    user !== undefined &&
    !user.disabled &&
    user.kind === "operator" &&
    !isBuiltInAccount(user.username) &&
    !users.getUserRoleNames(user.id).some((role) => role === ROLE_ADMIN || isReservedRole(role));

  return {
    usernameOf: (userId) => users.getUserById(userId)?.username,
    listOperatorUsernames() {
      return users
        .listUsers()
        .filter(isUsable)
        .map((u) => u.username)
        .sort((a, b) => a.localeCompare(b));
    },

    mintToken(username, ttlMs) {
      const user = users.getUserByUsername(username);
      if (!isUsable(user)) return null;
      const token = mint(user.id, ttlMs ?? DEFAULT_TTL_MS);
      if (token && lastLogged.get(user.id) !== token) {
        lastLogged.set(user.id, token);
        log(`Extension "${extensionName}" minted a token for user "${username}"`);
      }
      return token;
    },

    registerOwnerCounter(kind, counter) {
      return registerTriggerOwnerCounter(
        kind,
        (userId) => {
          const user = users.getUserById(userId);
          return user ? counter(user.username) : 0;
        },
        `ext:${extensionName}:${kind}`,
      );
    },
  };
}
