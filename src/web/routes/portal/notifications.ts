/**
 * Portal notification settings: how the caller is told about their tasks.
 *
 * - `GET  /api/portal/notifications` - the caller's channel, e-mail address, and the channels that are set up
 * - `PUT  /api/portal/notifications` - choose a channel (`null` for the default, `off` for none)
 * - `POST /api/portal/notifications/test` - send the caller a test notification
 *
 * Access (`hitl:respond`) is enforced by the central authorization table; every
 * route acts on the caller's own account only. The e-mail address is set by
 * administrators, so nobody can redirect notifications to an unverified address.
 *
 * @module
 */

import { Type } from "@sinclair/typebox";
import type { UserStore } from "@src/auth";
import type { TaskNotifier } from "@src/hitl";
import { Elysia } from "elysia";
import { getPrincipal } from "../../auth";
import { hitlViewerFor } from "../../portalEvents";

/** Dependencies of {@link portalNotificationRoutes}. */
export interface PortalNotificationRouteDeps {
  /** Getter for the task notifier (undefined when the server runs without a portal). */
  getNotifier: () => TaskNotifier | undefined;
  /** Getter for the user store. */
  getUserStore: () => UserStore | undefined;
}

/**
 * Creates the notification settings routes.
 *
 * @param deps - The services behind the routes
 * @returns Elysia plugin
 */
export function portalNotificationRoutes({ getNotifier, getUserStore }: PortalNotificationRouteDeps) {
  return new Elysia()
    .get("/api/portal/notifications", ({ request, status }) => {
      const notifier = getNotifier();
      const principal = getPrincipal(request);
      if (!notifier) return status(503, { error: "Notifications unavailable" });
      const settings = principal && notifier.settingsFor(principal.user.id);
      if (!settings) return status(401, { error: "Unauthorized" });
      return status(200, settings);
    })
    .put(
      "/api/portal/notifications",
      ({ body, request, status }) => {
        const notifier = getNotifier();
        const store = getUserStore();
        const principal = getPrincipal(request);
        if (!notifier || !store) return status(503, { error: "Notifications unavailable" });
        if (!principal) return status(401, { error: "Unauthorized" });
        if (!notifier.isValidChoice(body.channel)) {
          return status(400, { error: `Unknown notification channel "${body.channel}"` });
        }
        store.setNotifyChannel(principal.user.id, body.channel);
        const settings = notifier.settingsFor(principal.user.id);
        return settings ? status(200, settings) : status(401, { error: "Unauthorized" });
      },
      { body: Type.Object({ channel: Type.Union([Type.String({ minLength: 1, maxLength: 64 }), Type.Null()]) }) },
    )
    .post("/api/portal/notifications/test", async ({ request, status }) => {
      const notifier = getNotifier();
      const principal = getPrincipal(request);
      if (!notifier) return status(503, { error: "Notifications unavailable" });
      if (!principal) return status(401, { error: "Unauthorized" });
      const result = await notifier.sendTest(principal.user.id);
      if (result.ok) return status(200, { channel: result.channel });
      if (result.reason === "unreachable")
        return status(409, { error: "No notification channel reaches this account" });
      if (result.reason === "tooSoon") return status(429, { error: "A test was sent just now; wait a moment" });
      // The mail server's answer helps administrators only.
      const detail = hitlViewerFor(principal).canManage ? `: ${result.error}` : "";
      return status(502, { error: `The notification could not be sent${detail}` });
    });
}
