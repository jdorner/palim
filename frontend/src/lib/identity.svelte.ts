/**
 * Frontend identity store: the authenticated user and their serialized ability.
 *
 * Populated after login (or on app load) by fetching `GET /api/auth/me`. UI
 * gating uses {@link IdentityStore.can}, a thin wrapper over the shared,
 * dependency-free {@link canPerform}. The backend remains the authoritative
 * enforcement point; this only controls what the UI offers.
 *
 * @module
 */

import type { AppVersion } from "$shared/appVersion";
import {
  type AppAction,
  type AppSubject,
  type AuthenticatedUser,
  canPerform,
  missingPermissions,
  type Permission,
  type SerializedAbility,
} from "$shared/auth";
import { authFetch } from "./auth";

/** Reactive identity state backed by Svelte 5 runes. */
class IdentityStore {
  /** The authenticated user, or null when unknown/logged out. */
  user = $state<AuthenticatedUser | null>(null);
  /** The serialized ability, or null when unknown/logged out. */
  ability = $state<SerializedAbility | null>(null);
  /** Public URL of the portal (from `GET /api/auth/me`), or null when not configured. */
  portalUrl = $state<string | null>(null);
  /** Version of the running server (from `GET /api/auth/me`), or null when unknown. */
  version = $state<AppVersion | null>(null);

  /** Whether an authenticated identity is currently loaded. */
  get isAuthenticated(): boolean {
    return this.user !== null;
  }

  /** Whether the current user holds the admin (superuser) role. */
  get isAdmin(): boolean {
    return this.ability?.isAdmin ?? false;
  }

  /**
   * Fetches the current user and ability from the server.
   *
   * @returns True when an identity was loaded, false when unauthenticated.
   */
  async refresh(): Promise<boolean> {
    try {
      const res = await authFetch("/api/auth/me");
      if (!res.ok) {
        this.clear();
        return false;
      }
      const data = (await res.json()) as {
        user: AuthenticatedUser;
        ability: SerializedAbility;
        portalUrl?: string | null;
        version?: AppVersion;
      };
      this.user = data.user;
      this.ability = data.ability;
      this.portalUrl = data.portalUrl ?? null;
      this.version = data.version ?? null;
      return true;
    } catch {
      this.clear();
      return false;
    }
  }

  /**
   * Sets the identity directly (e.g. from a login response), avoiding a refetch.
   *
   * @param user - The authenticated user.
   * @param ability - The serialized ability.
   */
  set(user: AuthenticatedUser, ability: SerializedAbility): void {
    this.user = user;
    this.ability = ability;
  }

  /** Clears the identity (on logout or auth failure). */
  clear(): void {
    this.user = null;
    this.ability = null;
    this.portalUrl = null;
    this.version = null;
  }

  /**
   * Checks whether the current user may perform an action on a subject.
   *
   * Returns false when no identity is loaded. For ownership-scoped subjects,
   * pass the resource's owner id.
   *
   * @param action - The action to test.
   * @param subject - The subject to test.
   * @param ownerUserId - For `Session`, the session owner id.
   * @returns True when permitted.
   */
  can(action: AppAction, subject: AppSubject, ownerUserId?: string | null): boolean {
    if (!this.ability) return false;
    return canPerform(this.ability, action, subject, ownerUserId);
  }

  /**
   * Lists which of the given permissions the current user lacks.
   *
   * @param needed - The permissions to test.
   * @returns The missing ones, in the given order; none when no identity is loaded.
   */
  missing(needed: readonly Permission[]): Permission[] {
    return this.ability ? missingPermissions(this.ability, needed) : [];
  }
}

/** Singleton identity store shared across the app. */
export const identity = new IdentityStore();
