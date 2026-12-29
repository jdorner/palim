/**
 * Authentication routes: login, logout, and current-user introspection.
 *
 * - `POST /api/auth/login` - exchange username/password for an opaque bearer token.
 * - `POST /api/auth/logout` - revoke the presented bearer token.
 * - `GET /api/auth/me` - return the authenticated user, serialized ability, portal URL (null when unset), enabled features, and the server version (operators only).
 * - `PUT /api/auth/me/locale` - set or clear the caller's preferred UI locale.
 *
 * @module
 */

import { PASSWORD_MAX_LENGTH } from "@shared/auth";
import { SUPPORTED_LOCALES } from "@shared/i18n";
import { Type } from "@sinclair/typebox";
import { APP_VERSION } from "@src/appVersion";
import type { AuthResolver, ResolvedPrincipal, UserStore } from "@src/auth";
import { serializeAbility } from "@src/auth";
import { HITL_ENABLED, PORTAL_PUBLIC_URL } from "@src/config";
import { Elysia } from "elysia";
import { clientAddress, extractBearerToken, getPrincipal } from "../auth";
import type { LoginThrottle } from "../loginThrottle";

/** Minimal login-capable surface of the auth service. */
export interface LoginService extends AuthResolver {
  /**
   * Authenticate a username/password pair and issue a token.
   *
   * @param username - The login username.
   * @param password - The plaintext password.
   * @returns A login result (token + principal) or null on failure.
   */
  login(
    username: string,
    password: string,
  ): Promise<{
    token: string;
    expiresAt: number;
    principal: ResolvedPrincipal;
  } | null>;
  /**
   * Revoke a bearer token.
   *
   * @param token - The token to revoke.
   * @returns True when a session was removed.
   */
  logout(token: string): boolean;
}

/** A supported UI locale, or null to follow the browser language. */
export const LocaleValue = Type.Union([...SUPPORTED_LOCALES.map((l) => Type.Literal(l)), Type.Null()]);

/**
 * Creates the auth route group.
 *
 * @param getAuthService - Getter for the auth service (may be undefined during startup).
 * @param onSessionRevoked - Called after a logout revokes a token (e.g. to close its open WebSockets).
 * @param throttle - Optional brute-force throttle; locked-out attempts get 429 without checking the password.
 * @param getUserStore - Getter for the user store (persists self-service preferences such as the locale).
 * @returns Elysia plugin with auth routes.
 */
export function authRoutes(
  getAuthService: () => LoginService | undefined,
  onSessionRevoked?: () => void,
  throttle?: LoginThrottle,
  getUserStore?: () => UserStore | undefined,
) {
  return new Elysia()
    .post(
      "/api/auth/login",
      async ({ body, status, request, server, set }) => {
        const auth = getAuthService();
        if (!auth) return status(503, { error: "Auth service unavailable" });

        const ip = clientAddress(request, server);
        const waitMs = throttle?.retryAfterMs(ip, body.username) ?? 0;
        if (waitMs > 0) {
          const retryAfter = Math.ceil(waitMs / 1000);
          set.headers["retry-after"] = String(retryAfter);
          return status(429, { error: "Too many failed login attempts", retryAfter });
        }

        const result = await auth.login(body.username, body.password);
        if (!result) {
          throttle?.recordFailure(ip, body.username);
          return status(401, { error: "Invalid username or password" });
        }
        throttle?.recordSuccess(ip, body.username);
        return status(200, {
          token: result.token,
          expiresAt: result.expiresAt,
          user: result.principal.user,
          ability: serializeAbility(result.principal),
        });
      },
      {
        body: Type.Object({
          username: Type.String({ minLength: 1, description: "Login username" }),
          password: Type.String({ minLength: 1, maxLength: PASSWORD_MAX_LENGTH, description: "Plaintext password" }),
        }),
      },
    )
    .post("/api/auth/logout", ({ request, status }) => {
      const auth = getAuthService();
      if (!auth) return status(503, { error: "Auth service unavailable" });
      const token = extractBearerToken(request.headers.get("authorization"));
      const revoked = auth.logout(token);
      if (revoked) onSessionRevoked?.();
      return status(200, { success: revoked });
    })
    .get("/api/auth/me", ({ request, status }) => {
      const auth = getAuthService();
      if (!auth) return status(503, { error: "Auth service unavailable" });
      const token = extractBearerToken(request.headers.get("authorization"));
      const principal = auth.resolveToken(token);
      if (!principal) {
        return status(401, { error: "Unauthorized" });
      }
      return status(200, {
        user: principal.user,
        ability: serializeAbility(principal),
        portalUrl: PORTAL_PUBLIC_URL || null,
        features: { hitl: HITL_ENABLED },
        // End users have no use for the version, so portal accounts don't get it.
        ...(principal.user.kind === "portal" ? {} : { version: APP_VERSION }),
      });
    })
    .put(
      "/api/auth/me/locale",
      ({ body, request, status }) => {
        const store = getUserStore?.();
        if (!store) return status(503, { error: "User store unavailable" });
        const principal = getPrincipal(request);
        if (!principal) return status(401, { error: "Unauthorized" });
        store.setLocale(principal.user.id, body.locale);
        return status(200, { locale: body.locale });
      },
      { body: Type.Object({ locale: LocaleValue }) },
    );
}
