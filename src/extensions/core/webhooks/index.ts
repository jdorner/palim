/**
 * Webhooks extension - exposes authenticated HTTP endpoints that external
 * services (GitHub, Stripe, CRMs, etc.) can POST to, emitting domain events
 * on the shared event bus and starting the workflows they trigger. A workflow
 * with a `webhook-response` step answers the caller itself.
 *
 * Exposes:
 * - Receiver route: `POST /ext/webhooks/receive/:slug`
 * - Status route: `GET /ext/webhooks/status/:token`, for answers that took too long
 * - REST CRUD routes under `/ext/webhooks`
 * - Agent tool: `manage_webhooks` for create/list/delete/get
 *
 * Webhook registrations are persisted in the shared SQLite database via Drizzle ORM.
 *
 * Authentication supports HMAC-SHA256 signature verification (GitHub-style),
 * simple bearer token auth, or no authentication.
 *
 * State is encapsulated in a factory function so each call to
 * {@link createExtension} produces an isolated instance.
 */

import { formatValidationErrors } from "@ext/sdk";
import type { Extension, ExtensionContext, ExtensionManifest, Logger } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { IS_DEV, MAX_REQUEST_BODY_BYTES } from "@src/config";
import { clientAddress } from "@src/web/auth";
import { FailureLimiter } from "@src/web/failureLimiter";
import { registerTriggerOwnerCounter } from "@src/web/triggerOwnership";
import { webhookWorkflows } from "@src/web/webhookWorkflows";
import type { Context } from "elysia";
import { verifyAuth } from "./auth";
import { callStateResponse } from "./callResponse";
import { registerWebhookPresentType } from "./presentType";
import { CreateWebhookPayload, UpdateWebhookPayload } from "./schemas";
import { deleteWebhook, findWebhook, initStore, insertWebhook, loadAll, updateWebhookRecord } from "./store";
import type { WebhookAuthType, WebhookRegistration } from "./types";

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

/** Seconds a call waits for a workflow's answer unless configured otherwise. */
const DEFAULT_RESPONSE_TIMEOUT_S = 30;

/** Refused calls and status requests per minute and client address (no limit in development). */
const MAX_REFUSED_PER_MINUTE = 60;

const manifest = {
  name: "webhooks",
  version: "1.4.0",
  description: "Authenticated HTTP endpoints for receiving external service events",
  dependencies: [],
  core: true,
  settingsSchema: Type.Object({
    maxPayloadSize: Type.Number({
      title: "Max Payload Size",
      description: "Maximum allowed webhook payload size in bytes (at most the server's request body limit, 64 MB)",
      default: 1048576,
      minimum: 1024,
      maximum: MAX_REQUEST_BODY_BYTES,
    }),
    responseTimeout: Type.Integer({
      title: "Response Timeout (seconds)",
      description:
        "How long a call waits for the Webhook Response step of its workflow. After that the caller gets a 202 with an address to fetch the answer from. Reverse proxies in front of Palim must allow requests of this length.",
      default: DEFAULT_RESPONSE_TIMEOUT_S,
      minimum: 1,
      maximum: 3600,
    }),
  }),
  ui: {
    navigation: [
      {
        label: "Webhooks",
        route: "/webhooks",
        icon: "LinkIcon",
        order: 70,
        badgeKey: "webhookCount",
        iconColor: "text-emerald-500 dark:text-emerald-300",
      },
    ],
  },
} satisfies ExtensionManifest;

/**
 * Creates a fresh Webhooks extension instance with its own encapsulated state.
 *
 * @returns An {@link Extension} object ready to be loaded by the registry
 */
export function createExtension(): Extension {
  let logger: Logger;
  let unregisterOwnerCounter: (() => void) | undefined;
  let unregisterPresentType: (() => void) | undefined;
  let maxPayloadSize = 1024 * 1024; // 1 MB default
  let responseTimeoutMs = DEFAULT_RESPONSE_TIMEOUT_S * 1000;
  const failures = new FailureLimiter({ max: IS_DEV ? Number.POSITIVE_INFINITY : MAX_REFUSED_PER_MINUTE });

  /**
   * Checks that a call may use the webhook it names.
   *
   * @param reqCtx - The request
   * @returns The webhook and the raw body, or the refusal
   */
  async function authenticate(
    reqCtx: Context,
  ): Promise<{ registration: WebhookRegistration; rawBody: string } | Response> {
    const slug = (reqCtx.params as Record<string, string>).slug;
    if (!slug) return Response.json({ error: "Missing slug" }, { status: 400 });

    const registration = findWebhook(slug);
    if (!registration) return Response.json({ error: "Webhook not found" }, { status: 404 });
    if (!registration.enabled) return Response.json({ error: "Webhook is disabled" }, { status: 403 });

    // Deny unauthenticated webhooks in non-development environments
    if (registration.authType === "none" && !IS_DEV) {
      logger.warn(`Blocked unauthenticated webhook "${slug}" - authType "none" is only allowed in development`);
      return Response.json(
        { error: "Unauthenticated webhooks are only available in development mode" },
        { status: 403 },
      );
    }

    // Read raw body directly from request (body parsing is disabled)
    const rawBody = await reqCtx.request.text();

    if (rawBody.length > maxPayloadSize) {
      return Response.json({ error: "Payload too large" }, { status: 413 });
    }

    // Verify authentication
    const headerValue = reqCtx.headers[registration.headerName.toLowerCase()] ?? null;
    const authentic = await verifyAuth(registration, headerValue, rawBody);
    if (!authentic) {
      logger.warn(`Auth failed for webhook "${slug}"`);
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    return { registration, rawBody };
  }

  return {
    manifest,

    async initialize(ctx: ExtensionContext) {
      logger = ctx.log;
      initStore(ctx.db);

      // Read optional config
      const maxSizeCfg = ctx.config.get("MAX_PAYLOAD_SIZE");
      if (maxSizeCfg !== undefined) {
        const parsed = typeof maxSizeCfg === "number" ? maxSizeCfg : Number.parseInt(String(maxSizeCfg), 10);
        if (!Number.isNaN(parsed) && parsed > 0) maxPayloadSize = parsed;
      }

      const responseTimeout = Number(ctx.config.get("RESPONSE_TIMEOUT"));
      if (responseTimeout > 0) responseTimeoutMs = responseTimeout * 1000;

      // Load registrations
      const all = loadAll();
      logger.info(`Loaded ${all.length} webhook registration(s)`);

      // Lets user deletion refuse while the user still owns webhooks.
      unregisterOwnerCounter = registerTriggerOwnerCounter(
        "webhook",
        (userId) => loadAll().filter((w) => w.createdByUserId === userId).length,
      );

      // The chat card `webhook` (sandbox program `present`). Senders reach the
      // public URL, not the internal origin.
      unregisterPresentType = registerWebhookPresentType({ findWebhook, origin: () => ctx.urls.public });

      // ---------------------------------------------------------------
      // Receiver route: POST /ext/webhooks/receive/:slug
      // Body parsing is disabled so we receive the raw bytes for HMAC verification.
      // Public (no bearer token): each webhook authenticates the sender itself.
      // ---------------------------------------------------------------
      ctx.routes.register(
        "POST",
        "/receive/:slug",
        async (reqCtx) => {
          // Only refused calls are limited, so this replaces the server's request limit.
          const checked = await failures.guard(clientAddress(reqCtx.request, reqCtx.server), () =>
            authenticate(reqCtx),
          );
          if (checked instanceof Response) return checked;
          const { registration, rawBody } = checked;
          const { slug } = registration;

          // Parse payload
          let payload: unknown;
          try {
            payload = JSON.parse(rawBody);
          } catch {
            payload = rawBody;
          }

          // Domain event for other extensions; workflows are started below.
          ctx.events.emit({
            type: "webhook:received",
            context: {
              source: "webhooks",
              id: slug,
              slug,
              payload,
              ...(registration.createdByUserId ? { initiatorUserId: registration.createdByUserId } : {}),
            },
          });

          logger.info(`Webhook "${slug}" received`);

          const workflows = webhookWorkflows();
          // The server closes a connection without traffic after 30 seconds;
          // this one is answered at the latest when the response timeout ends.
          if (workflows?.answers(slug)) reqCtx.server?.timeout(reqCtx.request, 0);
          // Carry the creator's id so a triggered run acts with their authority.
          const outcome = await workflows?.receive({
            slug,
            payload,
            initiatorUserId: registration.createdByUserId ?? undefined,
            timeoutMs: responseTimeoutMs,
            signal: reqCtx.request.signal,
          });
          if (outcome?.kind !== "call") return Response.json({ ok: true }, { status: 202 });
          return callStateResponse(outcome.state, {
            runId: outcome.runId,
            statusUrl: `${ctx.urls.public}/ext/webhooks/status/${outcome.token}`,
          });
        },
        { parse: "none", public: true, rateLimit: false },
      );

      // ---------------------------------------------------------------
      // Status route: GET /ext/webhooks/status/:token
      // Public: the caller of a webhook has no Palim account. The random token
      // is the credential, and only the answer meant for the caller is shown.
      // ---------------------------------------------------------------
      ctx.routes.register(
        "GET",
        "/status/:token",
        async (reqCtx) => {
          const state = await failures.guard(
            clientAddress(reqCtx.request, reqCtx.server),
            () =>
              webhookWorkflows()?.status((reqCtx.params as Record<string, string>).token ?? "") ??
              Response.json({ error: "Not found" }, { status: 404 }),
          );
          return state instanceof Response ? state : callStateResponse(state);
        },
        { public: true, rateLimit: false },
      );

      // ---------------------------------------------------------------
      // CRUD routes for webhook registrations
      // ---------------------------------------------------------------

      // GET /ext/webhooks/
      ctx.routes.register("GET", "/", async () => {
        const all = loadAll();
        // Strip secrets from the response
        const safe = all.map(({ secret: _s, ...rest }) => rest);
        return Response.json(safe);
      });

      // POST /ext/webhooks/
      ctx.routes.register("POST", "/", async (reqCtx) => {
        const body = reqCtx.body as Record<string, unknown>;
        if (!Value.Check(CreateWebhookPayload, body)) {
          return Response.json(
            { error: `Validation failed: ${formatValidationErrors(CreateWebhookPayload, body)}` },
            { status: 400 },
          );
        }

        const data = body as {
          slug: string;
          name: string;
          authType: WebhookAuthType;
          secret?: string;
          headerName?: string;
          enabled?: boolean;
        };

        // Deny authType "none" in non-development environments
        if (data.authType === "none" && !IS_DEV) {
          return Response.json(
            { error: 'authType "none" is only allowed in development mode (NODE_ENV=development)' },
            { status: 400 },
          );
        }

        if (findWebhook(data.slug)) {
          return Response.json({ error: `Webhook "${data.slug}" already exists` }, { status: 409 });
        }

        if (data.authType !== "none" && (!data.secret || data.secret.length < 8)) {
          return Response.json(
            { error: "Secret is required (min 8 chars) for hmac-sha256 and bearer auth" },
            { status: 400 },
          );
        }

        const defaultHeader =
          data.authType === "none" ? "" : data.authType === "bearer" ? "Authorization" : "X-Hub-Signature-256";

        const registration: WebhookRegistration = {
          slug: data.slug,
          name: data.name,
          authType: data.authType,
          secret: data.secret || "",
          headerName: data.headerName || defaultHeader,
          enabled: data.enabled ?? true,
          createdAt: Date.now(),
          createdByUserId: ctx.auth.requestUserId(reqCtx.request) ?? null,
        };

        insertWebhook(registration);
        ctx.messaging.broadcast({ type: "webhooks_reload" });

        logger.info(`Created webhook "${data.slug}"`);
        const { secret: _s, ...safe } = registration;
        return Response.json(safe, { status: 201 });
      });

      // GET /ext/webhooks/:slug - get webhook details (secret stripped)
      ctx.routes.register("GET", "/:slug", async (reqCtx) => {
        const slug = (reqCtx.params as Record<string, string>).slug;
        if (!slug) return Response.json({ error: "Missing slug" }, { status: 400 });

        const wh = findWebhook(slug);
        if (!wh) return Response.json({ error: "Not found" }, { status: 404 });

        const { secret: _s, ...safe } = wh;
        return Response.json(safe);
      });

      // DELETE /ext/webhooks/:slug
      ctx.routes.register("DELETE", "/:slug", async (reqCtx) => {
        const slug = (reqCtx.params as Record<string, string>).slug;
        if (!slug) return Response.json({ error: "Missing slug" }, { status: 400 });

        const existing = findWebhook(slug);
        if (!existing) return Response.json({ error: "Not found" }, { status: 404 });

        if (!deleteWebhook(slug)) {
          return Response.json({ error: "Not found" }, { status: 404 });
        }

        ctx.messaging.broadcast({ type: "webhooks_reload" });
        logger.info(`Deleted webhook "${slug}"`);
        return Response.json({ ok: true });
      });

      // PUT /ext/webhooks/:slug - update an existing webhook
      ctx.routes.register("PUT", "/:slug", async (reqCtx) => {
        const slug = (reqCtx.params as Record<string, string>).slug;
        if (!slug) return Response.json({ error: "Missing slug" }, { status: 400 });

        const body = reqCtx.body as Record<string, unknown>;
        if (!Value.Check(UpdateWebhookPayload, body)) {
          return Response.json(
            { error: `Validation failed: ${formatValidationErrors(UpdateWebhookPayload, body)}` },
            { status: 400 },
          );
        }

        const existing = findWebhook(slug);
        if (!existing) return Response.json({ error: "Not found" }, { status: 404 });

        const updates = body as {
          name?: string;
          authType?: WebhookAuthType;
          secret?: string;
          headerName?: string;
          enabled?: boolean;
        };

        // Deny switching to authType "none" in non-development environments
        if (updates.authType === "none" && !IS_DEV) {
          return Response.json(
            { error: 'authType "none" is only allowed in development mode (NODE_ENV=development)' },
            { status: 400 },
          );
        }

        // Determine the effective authType after this update
        const effectiveAuthType = updates.authType ?? existing.authType;

        // If switching to an authenticated type, ensure a valid secret exists
        if (effectiveAuthType !== "none") {
          const effectiveSecret = updates.secret ?? existing.secret;
          if (!effectiveSecret || effectiveSecret.length < 8) {
            return Response.json(
              { error: "Secret is required (min 8 chars) for hmac-sha256 and bearer auth" },
              { status: 400 },
            );
          }
        }

        // Build the update payload
        const mergeUpdates: Partial<Omit<WebhookRegistration, "slug" | "createdAt">> = {};

        // If switching to "none", clear secret and headerName
        if (updates.authType === "none") {
          mergeUpdates.authType = "none";
          mergeUpdates.secret = "";
          mergeUpdates.headerName = "";
        } else if (updates.authType !== undefined) {
          mergeUpdates.authType = updates.authType;
        }

        if (updates.name !== undefined) mergeUpdates.name = updates.name;
        if (updates.secret !== undefined && effectiveAuthType !== "none") mergeUpdates.secret = updates.secret;
        if (updates.headerName !== undefined) mergeUpdates.headerName = updates.headerName;
        if (updates.enabled !== undefined) mergeUpdates.enabled = updates.enabled;
        // The editor becomes the owner, so the webhook never runs edited config
        // with the previous owner's authority.
        mergeUpdates.createdByUserId = ctx.auth.requestUserId(reqCtx.request) ?? null;

        const updated = updateWebhookRecord(slug, mergeUpdates);
        if (!updated) return Response.json({ error: "Not found" }, { status: 404 });

        ctx.messaging.broadcast({ type: "webhooks_reload" });
        logger.info(`Updated webhook "${slug}"`);
        const { secret: _s, ...safe } = updated;
        return Response.json(safe);
      });
    },

    async shutdown() {
      unregisterOwnerCounter?.();
      unregisterPresentType?.();
    },
  };
}

export default createExtension();
