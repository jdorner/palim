/**
 * Web server factory - creates the Elysia app, wires auth middleware,
 * WebSocket, and composes route modules from `./routes/`.
 */

import path from "node:path";
import { isPortalPath } from "@shared/auth";
import { OAUTH_CALLBACK_PATH, OAUTH_CLIENT_METADATA_PATH } from "@shared/connections";
import { type AuthService, hashToken, type UserStore } from "@src/auth";
import {
  configuredPublicUrl,
  EXT_UI_DIR,
  IS_DEV,
  MAX_REQUEST_BODY_BYTES,
  PROJECT_DIR,
  publicBaseUrl,
} from "@src/config";
import type { OAuthSignIn } from "@src/connections/oauth/signIn";
import type { ConnectionService } from "@src/connections/service";
import type { ExtensionRegistry } from "@src/extensions";
import type { HitlService, TaskNotifier } from "@src/hitl";
import type { AgentJob, ChatJob } from "@src/jobs";
import type { PortalLauncherRegistry, PortalSubmissions, PortalUploads, SubmissionViews } from "@src/portal";
import type { ManagedQueuePort } from "@src/queue";
import type { SecretVault } from "@src/secrets/vault";
import { getSessionStore } from "@src/session";
import { createSessionChangeNotifier, type NotifySessionChanged } from "@src/session/sessionEvents";
import { mainLogger as log } from "@src/utils/logger";
import type { VariableStore } from "@src/variables/store";
import { type AnyElysia, type Context, Elysia } from "elysia";
import { rateLimit } from "elysia-rate-limit";
import { clientAddress, extractBearerToken, extractWsToken, resolveRequestPrincipal, setPrincipal } from "./auth";
import { authorizeRequest } from "./authorize";
import { type ChatSessionGuard, createChatSessionGuard } from "./chatSessionGuard";
import { compression } from "./compression";
import { corsHeaders } from "./corsHeaders";
import { ExtensionRouter } from "./extensionRouter";
import { serveExtensionUiAsset } from "./extensionUiAssets";
import { LoginThrottle } from "./loginThrottle";
import { QueueMonitor, WS_CLOSE_PORTAL_ACCOUNT } from "./monitor";
import { PortalEventHub } from "./portalEvents";
import { authRoutes } from "./routes/auth";
import { chatRoutes } from "./routes/chat";
import { connectionOAuthRoutes } from "./routes/connectionOAuth";
import { connectionRoutes } from "./routes/connections";
import { extensionRoutes } from "./routes/extensions";
import { globalSecretRoutes } from "./routes/globalSecrets";
import { globalVariableRoutes } from "./routes/globalVariables";
import { i18nRoutes } from "./routes/i18n";
import { jobRoutes } from "./routes/jobs";
import { modelRoutes } from "./routes/models";
import { portalRoutes } from "./routes/portal";
import { secretRoutes } from "./routes/secrets";
import { sessionRoutes } from "./routes/sessions";
import { userRoutes } from "./routes/users";
import { workFileRoutes } from "./routes/workFiles";
import { securityHeaders } from "./securityHeaders";
import { staticFiles } from "./staticFiles";

/**
 * Requests per minute for each authenticated token. Keyed by token rather than
 * user, so a user's browser session and the internal token their agent jobs run
 * with get separate buckets: a runaway sandbox loop cannot starve the UI.
 */
const AUTHENTICATED_RATE_LIMIT = 1000;

/**
 * Requests per minute per client IP for unauthenticated traffic (login, public
 * extension routes, WebSocket upgrades, rejected tokens). Login additionally
 * has its own failure throttle ({@link LoginThrottle}). Extension routes with
 * `{ rateLimit: false }` (webhooks, MCP server) are exempt and limit refused callers themselves.
 */
const UNAUTHENTICATED_RATE_LIMIT = 60;

/** Dependencies injected into the web server factory. */
interface WebServerDeps {
  /** The managed agent queue for general agent prompt jobs. */
  agentQueue: ManagedQueuePort<AgentJob>;
  /** The managed chat queue for conversational interactions. */
  chatQueue: ManagedQueuePort<ChatJob>;
  /** Getter for the extension registry (available after extensions are initialized). */
  getRegistry: () => ExtensionRegistry | undefined;
  /** Optional SecretVault instance (undefined when no master key is configured). */
  secretVault?: SecretVault;
  /** VariableStore instance for plaintext global variables (always available). */
  variableStore?: VariableStore;
  /** Connection service (connections and their types). */
  connectionService?: ConnectionService;
  /** OAuth2 sign-in of connections. */
  connectionSignIn?: OAuthSignIn;
  /** Authentication service resolving bearer tokens to principals and issuing logins. */
  authService?: AuthService;
  /** User store for account/role lookups (used by admin routes). */
  userStore?: UserStore;
  /** Human task (HITL) service backing the portal API. Absent when HITL is disabled. */
  hitlService?: HitlService;
  /** Notifies assignees about their tasks (set together with `hitlService`). */
  taskNotifier?: TaskNotifier;
  /** Portal workflow launchers. Absent when HITL (and with it the portal) is disabled. */
  portalLaunchers?: PortalLauncherRegistry;
  /** Files uploaded in the portal. */
  portalUploads?: PortalUploads;
  /** What portal users started. */
  portalSubmissions?: PortalSubmissions;
  /** Submissions as the people who sent them see them. */
  portalSubmissionViews?: SubmissionViews;
}

/** Dependencies of the `/api` route modules: the server's own plus the parts it builds. */
export interface ApiRouteDeps extends WebServerDeps {
  /** Queue monitor backing the job routes and chat ownership. */
  monitor: QueueMonitor;
  /** Guard against posting into a session that is still generating. */
  chatSessionGuard: ChatSessionGuard;
  /** Announces session changes to the owner's other tabs and devices. */
  notifySessionChanged: NotifySessionChanged;
  /** Re-checks open WebSockets after credentials change. */
  revalidateSockets: () => void;
  /** Getter for the portal event hub (absent when HITL is disabled). */
  getPortalEventHub: () => PortalEventHub | undefined;
}

/** Options for starting the web server. */
interface WebServerListenOptions {
  /** Hostname to bind to (e.g. "localhost", "0.0.0.0"). */
  hostname?: string;
  /** Port number to listen on. */
  port?: number;
  /** Largest accepted request body in bytes (default {@link MAX_REQUEST_BODY_BYTES}). */
  maxRequestBodySize?: number;
}

/**
 * Creates the Elysia web server with WebSocket support but does NOT start listening.
 * Call {@link startWebServer} once core setup is done. Extension routes live in the returned
 * {@link ExtensionRouter} and may be added or removed at any time, including after listen.
 *
 * @param deps - The managed queues and registry getter to wire into the server
 * @param deps.agentQueue - Queue for general agent prompt jobs
 * @param deps.chatQueue - Queue for conversational chat jobs
 * @param deps.getRegistry - Getter for the extension registry
 * @returns Object containing the Elysia app instance, QueueMonitor, and extension router
 */
export async function createWebServer(deps: WebServerDeps) {
  const { agentQueue, chatQueue, authService } = deps;

  // Runtime table of extension routes (filled by the route registry). Dispatched
  // through the fixed `/ext/*` mount below so routes can change after listen().
  const extensionRouter = new ExtensionRouter();
  const dispatchExtension = (ctx: Context) => extensionRouter.dispatch(ctx);

  // Feed managed queues to the monitor for event-based tracking
  const monitor = new QueueMonitor([agentQueue, chatQueue]);
  const chatSessionGuard = createChatSessionGuard(chatQueue);
  // Lets the monitor drop or re-scope open sockets when their credentials change.
  if (authService) monitor.setAuthResolver(authService);
  const revalidateSockets = () => monitor.revalidateClients();

  const notifySessionChanged = createSessionChangeNotifier((event) => monitor.broadcast(event));
  // Live task updates for the portal (portal accounts cannot use the WebSocket).
  const portalEventHub =
    deps.hitlService && authService
      ? new PortalEventHub(deps.hitlService, authService, deps.portalSubmissions)
      : undefined;
  const app = new Elysia()
    // First, so every response gets the CSP/HSTS headers, including early returns (portal redirect).
    .use(securityHeaders())
    .get("/health", () => "OK")
    .use(compression())
    // The portal (end-user app), when built and HITL is enabled, at /portal/ (before the operator UI's catch-all).
    .use(deps.hitlService ? await portalStatic() : new Elysia({ name: "portal-static" }))
    .use(await staticFiles(path.join(PROJECT_DIR, "frontend", "dist")))
    .use(corsHeaders())
    .use(
      rateLimit({
        duration: 60_000,
        // Authenticated requests are bucketed per token, everything else per IP.
        generator: (request, server) => {
          if (authService && resolveRequestPrincipal(request, authService)) {
            return `tok:${hashToken(extractBearerToken(request.headers.get("authorization")))}`;
          }
          return `ip:${clientAddress(request, server)}`;
        },
        max: (key) => {
          if (IS_DEV) return Number.MAX_SAFE_INTEGER;
          return key.startsWith("tok:") ? AUTHENTICATED_RATE_LIMIT : UNAUTHENTICATED_RATE_LIMIT;
        },
        skip: (request) => {
          const path = new URL(request.url).pathname;
          if (path.startsWith("/ext/")) return extensionRouter.isRateLimitExempt(request.method, path);
          return !path.startsWith("/api/") && !path.startsWith("/ws");
        },
      }),
    )
    .onBeforeHandle((ctx) => authCheck(ctx, authService, extensionRouter))
    // --- Route modules ---
    .use(
      apiRoutes({
        ...deps,
        monitor,
        chatSessionGuard,
        notifySessionChanged,
        revalidateSockets,
        getPortalEventHub: () => portalEventHub,
      }),
    )
    // --- Compiled extension UI bundles (public, content-hashed) ---
    .get("/ext-ui/*", ({ request }) => serveExtensionUiAsset(new URL(request.url).pathname, EXT_UI_DIR))
    // --- Extension routes (dynamic; body parsing is done per route by the router) ---
    .get("/ext/*", dispatchExtension, { parse: "none" })
    .post("/ext/*", dispatchExtension, { parse: "none" })
    .put("/ext/*", dispatchExtension, { parse: "none" })
    .patch("/ext/*", dispatchExtension, { parse: "none" })
    .delete("/ext/*", dispatchExtension, { parse: "none" })
    // --- WebSocket ---
    .ws("/ws", {
      async open(ws) {
        // Resolve the per-user identity from the auth subprotocol. When no auth
        // service is wired (should not happen in production), reject to fail closed.
        const token = extractWsToken(ws.data.request.headers.get("sec-websocket-protocol"));
        const principal = authService?.resolveToken(token) ?? null;
        if (!principal) {
          ws.close(4001, "Unauthorized");
          return;
        }
        // Portal accounts use the portal's own event stream, never the operator socket.
        if (principal.user.kind === "portal") {
          ws.close(WS_CLOSE_PORTAL_ACCOUNT, "Portal accounts cannot use the operator WebSocket");
          return;
        }
        // Keep the token so the monitor can revalidate this connection later.
        monitor.addClient(ws, principal, token);
      },
      close(ws) {
        monitor.removeClient(ws);
      },
    });

  return { app, monitor, extensionRouter, portalEventHub };
}

/**
 * Starts the Elysia server listening on the given host and port.
 * Extension routes are dispatched dynamically and need not be registered beforehand.
 *
 * @param app - The Elysia app instance from {@link createWebServer}
 * @param opts - Server listen options (hostname, port, request body cap)
 */
export function startWebServer(app: AnyElysia, opts: WebServerListenOptions) {
  app.listen({ ...opts, maxRequestBodySize: opts.maxRequestBodySize ?? MAX_REQUEST_BODY_BYTES });
  log.info(`Web UI available at ${app.server?.url}`);
}

/**
 * Serves the built portal (`portal/dist`) at `/portal/`, when it exists.
 * Its assets use relative URLs, so `/portal` redirects to `/portal/`.
 *
 * @returns An Elysia plugin (empty when the portal is not built)
 */
async function portalStatic(): Promise<Elysia> {
  const dir = path.join(PROJECT_DIR, "portal", "dist");
  const plugin = new Elysia({ name: "portal-static" });
  if (!(await Bun.file(path.join(dir, "index.html")).exists())) return plugin;
  log.info(`Serving the portal from ${dir} at /portal/`);
  return plugin
    .onRequest(({ request }) => {
      // Before routing: the static plugin would otherwise answer /portal itself.
      const url = new URL(request.url);
      if (url.pathname === "/portal") return Response.redirect(new URL(`/portal/${url.search}`, url).toString(), 302);
    })
    .use(await staticFiles(dir, "/portal")) as unknown as Elysia;
}

/**
 * Composes every `/api` route module into one plugin. The server mounts it
 * after its auth middleware; tests use it to list the registered routes
 * without building the whole server (static assets, CORS, rate limit).
 *
 * @param d - The route modules' dependencies
 * @returns Elysia plugin with all `/api` routes
 */
export function apiRoutes(d: ApiRouteDeps) {
  return new Elysia()
    .use(
      authRoutes(
        () => d.authService,
        d.revalidateSockets,
        new LoginThrottle(),
        () => d.userStore,
      ),
    )
    .use(jobRoutes(d.monitor))
    .use(extensionRoutes(d.getRegistry))
    .use(i18nRoutes(d.getRegistry))
    .use(modelRoutes(d.getRegistry))
    .use(
      chatRoutes(
        d.chatQueue,
        d.chatSessionGuard,
        (chatId, userId) => d.monitor.registerChatOwner(chatId, userId),
        d.notifySessionChanged,
      ),
    )
    .use(sessionRoutes(d.chatSessionGuard, d.notifySessionChanged))
    .use(secretRoutes(d.getRegistry, () => d.secretVault))
    .use(globalSecretRoutes(() => d.secretVault))
    .use(globalVariableRoutes(() => d.variableStore))
    .use(workFileRoutes())
    .use(
      connectionRoutes(
        () => d.connectionService,
        (type) =>
          d
            .getRegistry()
            ?.getRegisteredStepTypes()
            .find((st) => st.type === type)?.handler.schema,
        () => d.getRegistry()?.getConnectionUsageProviders() ?? [],
      ),
    )
    .use(connectionOAuthRoutes(() => d.connectionSignIn, publicBaseUrl, configuredPublicUrl))
    .use(
      portalRoutes({
        getService: () => d.hitlService,
        getHub: d.getPortalEventHub,
        getNotifier: () => d.taskNotifier,
        getUserStore: () => d.userStore,
        getLaunchers: () => d.portalLaunchers,
        getUploads: () => d.portalUploads,
        getSubmissions: () => d.portalSubmissions,
        getSubmissionViews: () => d.portalSubmissionViews,
      }),
    )
    .use(
      userRoutes(
        () => d.userStore,
        () => d.authService,
        d.revalidateSockets,
        (userId) => getSessionStore().deleteByUser(userId),
      ),
    );
}

/**
 * HTTP request middleware: authenticates the bearer token to a per-user
 * principal, attaches it to the request, and enforces coarse route
 * authorization via the central rule table.
 *
 * Public paths (static assets, `/api/auth/login`, extension routes registered
 * with `{ public: true }` such as webhook receive) are exempt. Protected paths require a resolvable token (else 401) and must pass
 * the authorization rules for the method+path (else 403). Portal accounts may
 * only reach the portal path prefixes (else 403). Fine-grained
 * ownership checks live in the individual route handlers.
 *
 * @param params - Elysia handler parameters (request + status helper).
 * @param authService - The resolver mapping tokens to principals.
 * @param extensionRouter - Extension route table (identifies routes that opted out of token auth).
 * @returns A 401/403 response when unauthenticated/unauthorized; otherwise undefined.
 */
export function authCheck(
  params: { request: Request; status: any },
  authService: WebServerDeps["authService"],
  extensionRouter?: ExtensionRouter,
) {
  const url = new URL(params.request.url);
  const path = url.pathname;

  // Only /api/ and /ext/ paths are protected; everything else (static assets,
  // health) is public.
  if (!path.startsWith("/api/") && !path.startsWith("/ext/")) return;
  // Public auth endpoint (login).
  if (path === "/api/auth/login") return;
  // Extension routes that authenticate callers themselves (webhook HMAC, OAuth state).
  if (extensionRouter?.isPublic(params.request.method, path)) return;
  // The OAuth2 provider redirect of a connection sign-in (authorized by its single-use state).
  if (params.request.method === "GET" && path === OAUTH_CALLBACK_PATH) return;
  // The OAuth client metadata document, fetched by authorization servers (holds no secrets).
  if (params.request.method === "GET" && path === OAUTH_CLIENT_METADATA_PATH) return;

  // Fail closed if the auth service is missing (misconfiguration).
  if (!authService) {
    return params.status(503, { error: "Auth service unavailable" });
  }

  const principal = resolveRequestPrincipal(params.request, authService);
  if (!principal) {
    return params.status(401, { error: "Unauthorized" });
  }

  // Attach identity for downstream handlers (ownership checks, admin routes).
  setPrincipal(params.request, principal);

  // Portal accounts are fenced to the portal API, whatever their roles grant.
  if (principal.user.kind === "portal" && !isPortalPath(path)) {
    return params.status(403, { error: "Portal accounts can only use the portal" });
  }

  // Coarse, feature-level authorization from the central rule table.
  const decision = authorizeRequest(params.request.method, path, principal.ability);
  if (!decision.allowed) {
    return params.status(403, { error: "Forbidden" });
  }
  if (decision.requiresLogin && principal.sessionOrigin !== "login") {
    return params.status(403, { error: "Only a signed-in user can do this, not the agent or a workflow" });
  }
}
