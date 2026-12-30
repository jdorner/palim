/**
 * Helpers for capturing trigger and workflow-run ownership.
 *
 * Trigger registrations (webhooks, file watchers, schedules) record the user
 * who created or last edited them (`createdByUserId`). This is only a record: it
 * neither restricts who may change a trigger (that is gated by `triggers:write`
 * alone) nor decides what a started workflow may do.
 *
 * These helpers read the request principal established by the core auth check,
 * so they work uniformly for core-extension routes (which are protected by the
 * same global auth hook).
 *
 * @module
 */

import type { Permission } from "@shared/auth";
import { getPrincipal } from "./auth";

/**
 * Returns the id of the user who made the current request, or undefined when
 * unauthenticated (should not happen for protected routes).
 *
 * @param request - The incoming request.
 * @returns The requesting user's id, or undefined.
 */
export function requestUserId(request: Request): string | undefined {
  return getPrincipal(request)?.user.id;
}

/**
 * Returns the username of the user who made the current request, or
 * undefined when unauthenticated. For messages that name the user (e.g.
 * "Cancelled by alice"); record ownership with {@link requestUserId}.
 *
 * @param request - The incoming request.
 * @returns The requesting user's username, or undefined.
 */
export function requestUsername(request: Request): string | undefined {
  return getPrincipal(request)?.user.username;
}

/**
 * Whether the user who made the current request holds the built-in `admin`
 * (superuser) role. False when unauthenticated.
 *
 * @param request - The incoming request.
 * @returns True for an admin principal.
 */
export function requestIsAdmin(request: Request): boolean {
  return getPrincipal(request)?.isAdmin === true;
}

/**
 * Whether the user who made the current request holds a permission (admins
 * hold all). False when unauthenticated.
 *
 * @param request - The incoming request.
 * @param permission - The permission.
 * @returns True when the user holds it.
 */
export function requestHasPermission(request: Request, permission: Permission): boolean {
  const principal = getPrincipal(request);
  return (
    principal !== undefined && principal !== null && (principal.isAdmin || principal.permissions.includes(permission))
  );
}

/**
 * Counts the things of one kind that act as a user. Registered through
 * `ctx.internal.identity.registerOwnerCounter` so user deletion can refuse
 * while something still needs the account.
 */
export type TriggerOwnerCounter = (userId: string) => number | Promise<number>;

/**
 * Registered counters keyed by registration key. The key defaults to the kind;
 * extensions register under a key namespaced by their name, so they can never
 * replace a core counter or one of another extension.
 */
const ownerCounters = new Map<string, { kind: string; counter: TriggerOwnerCounter }>();

/**
 * Registers a counter for triggers of the given kind.
 *
 * @param kind - Human-readable singular trigger kind, used in error messages.
 * @param counter - Returns how many triggers of this kind the user created.
 * @param key - Registration key (defaults to `kind`); a later registration under the same key replaces the earlier one.
 * @returns A function that removes the registration (call it on shutdown).
 */
export function registerTriggerOwnerCounter(
  kind: string,
  counter: TriggerOwnerCounter,
  key: string = kind,
): () => void {
  const entry = { kind, counter };
  ownerCounters.set(key, entry);
  return () => {
    if (ownerCounters.get(key) === entry) ownerCounters.delete(key);
  };
}

/**
 * Counts the triggers a user created, per kind, across all registered counters.
 *
 * @param userId - The user id.
 * @returns Kinds with a non-zero count, in registration order.
 * @throws When a counter throws.
 */
export async function countTriggersOwnedBy(userId: string): Promise<{ kind: string; count: number }[]> {
  const results: { kind: string; count: number }[] = [];
  for (const { kind, counter } of ownerCounters.values()) {
    const count = await counter(userId);
    if (count > 0) results.push({ kind, count });
  }
  return results;
}
