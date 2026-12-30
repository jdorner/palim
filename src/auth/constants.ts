/**
 * Shared constants for the auth subsystem.
 *
 * @module
 */

/**
 * Username of the built-in non-login `system` account.
 *
 * This account has no usable password (empty hash, which never verifies), so it
 * can never authenticate via login. It exists solely so the system principal
 * can be minted an internal token for genuine background/boot calls with no
 * originating user.
 */
export const SYSTEM_USERNAME = "system";

/**
 * Username of the built-in non-login account the steps of workflow runs act as.
 *
 * What a run may do is decided by the approved workflow (the tools and skills
 * of its steps), not by a person's permissions, so it needs no person's account.
 */
export const WORKFLOWS_USERNAME = "system:workflows";

/**
 * Whether a username belongs to a built-in account, which nobody can log in
 * as, change, delete, or assign tasks to.
 *
 * @param username - The username.
 * @returns True for the built-in accounts.
 */
export function isBuiltInAccount(username: string): boolean {
  return username === SYSTEM_USERNAME || username === WORKFLOWS_USERNAME;
}
