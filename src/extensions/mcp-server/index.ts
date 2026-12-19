/**
 * mcp-server extension - offers Palim's workflows to MCP clients (Claude Code,
 * Claude Desktop, Cursor, ...) at `POST /ext/mcp-server/mcp`.
 *
 * It exposes workflows only: list and inspect them, start runs, follow
 * runs (with step results), and resume steps waiting for a signal.
 *
 * Auth is one fixed bearer token (the `MCP_TOKEN` secret). Every call acts as
 * the configured run-as user: the extension mints a short-lived token for that
 * account and calls the workflows routes with it, so the user's permissions
 * apply and the runs are owned by (and their steps execute as) that user. The
 * optional `allowedWorkflows` patterns narrow which workflows are reachable;
 * an empty list exposes all of them.
 */

import type { Extension, ExtensionContext, ExtensionManifest, IdentityApi, Logger } from "@ext/types";
import { Type } from "@sinclair/typebox";
// biome-ignore lint/style/noRestrictedImports: Built-in extension limits refused callers with the core limiter
import { IS_DEV } from "@src/config";
// biome-ignore lint/style/noRestrictedImports: Built-in extension limits refused callers with the core limiter
import { clientAddress } from "@src/web/auth";
// biome-ignore lint/style/noRestrictedImports: Built-in extension limits refused callers with the core limiter
import { FailureLimiter } from "@src/web/failureLimiter";
import type { Context } from "elysia";
import { allowsAll, createAllowCheck, normalizePatterns, patternSuggestions } from "./allowList";
import { handleMcpRequest } from "./endpoint";
import { createWorkflowsClient } from "./workflowsClient";

/** Name of the secret holding the bearer token MCP clients present. */
const MCP_TOKEN = "MCP_TOKEN";

/** Dynamic items provider filling the run-as dropdown. */
const OPERATOR_USERNAMES_PROVIDER = "mcp-server-operator-usernames";

/** Dynamic items provider suggesting workflow patterns for the allow-list. */
const WORKFLOW_PATTERNS_PROVIDER = "mcp-server-workflow-patterns";

/** Kind shown when deleting the run-as user is refused. */
const OWNER_KIND = "MCP server run-as binding";

/** Lifetime of the run-as token the extension mints (1 hour). */
const USER_TOKEN_TTL_MS = 60 * 60 * 1000;

/** A cached run-as token is replaced this long before it expires. */
const USER_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;

/** Default budget for step results in one `get_run` reply. */
const DEFAULT_MAX_RESULT_CHARS = 20000;

/** Requests with a missing or wrong token per minute and client address (no limit in development). */
const MAX_REFUSED_PER_MINUTE = 60;

const manifest = {
  name: "mcp-server",
  version: "0.6.0",
  description:
    "Offers Palim workflows to MCP clients: list and inspect workflows, start runs, follow them, and resume waiting steps",
  dependencies: ["workflows"],
  settingsSchema: Type.Object({
    runAsUser: Type.Optional(
      Type.String({
        title: "Run as user",
        description:
          "Operator account all MCP calls act as. Its permissions apply, and it owns the runs MCP starts. Use a dedicated account with only the rights it needs.",
        default: "",
        availableItems: [],
        dynamicItems: OPERATOR_USERNAMES_PROVIDER,
      }),
    ),
    allowedWorkflows: Type.Optional(
      Type.Array(Type.String(), {
        title: "Allowed workflows",
        description:
          "Patterns of the workflows MCP clients may see and use, e.g. workflow:* or workflow:manual-motd-message (a trailing * matches by prefix). Empty allows all workflows.",
        default: [],
        availableItems: [],
        dynamicItems: WORKFLOW_PATTERNS_PROVIDER,
        allowCustomItems: true,
      }),
    ),
    maxResultChars: Type.Optional(
      Type.Integer({
        title: "Result size limit",
        description: "Maximum characters of step results returned by one get_run call; larger results are truncated.",
        default: DEFAULT_MAX_RESULT_CHARS,
        minimum: 1000,
        maximum: 1000000,
      }),
    ),
  }),
  secretsSchema: [{ key: MCP_TOKEN, description: "Bearer token MCP clients send to authenticate", required: true }],
} satisfies ExtensionManifest;

/**
 * Creates a fresh mcp-server extension instance.
 *
 * @returns An {@link Extension} object ready to be loaded by the registry
 */
export function createExtension(): Extension {
  let logger: Logger;
  let token: string | null = null;
  let unregisterOwner: (() => void) | null = null;
  const failures = new FailureLimiter({ max: IS_DEV ? Number.POSITIVE_INFINITY : MAX_REFUSED_PER_MINUTE });

  return {
    manifest,

    async initialize(ctx: ExtensionContext) {
      logger = ctx.log;
      const identity: IdentityApi | undefined = ctx.internal?.identity;

      const runAsUser = () => String(ctx.config.get("RUN_AS_USER", "") ?? "").trim();

      /**
       * Whether the run-as user was usable at the last check, so requests can
       * refresh the warnings when that changes (the account may be disabled,
       * re-enabled, or demoted at any time without a settings change).
       */
      let runAsUsable: boolean | null = null;

      /** Recomputes the settings warnings (shown as a banner on the extension settings). */
      const refreshWarnings = () => {
        const warnings: string[] = [];
        if (!identity) warnings.push("User accounts are not available; MCP requests are refused.");
        if (!token) warnings.push(`Set the ${MCP_TOKEN} secret; MCP requests are refused until then.`);
        const user = runAsUser();
        runAsUsable = Boolean(user && identity?.listOperatorUsernames().includes(user));
        if (!user) warnings.push("Choose the run-as user; MCP requests are refused until then.");
        else if (identity && !runAsUsable) {
          warnings.push(
            `Run-as user "${user}" does not exist, is disabled, is a portal account, or holds the admin role; MCP requests are refused until then.`,
          );
        }
        ctx.status.setWarnings(warnings);
      };

      /**
       * Run-as token reused across requests. MCP clients send several requests
       * per connection (initialize, tools/list, ...), and minting one per request
       * would flood the audit log.
       */
      let userToken: { user: string; token: string; expiresAt: number } | null = null;

      /**
       * Returns a token for the run-as user, reusing the cached one until shortly
       * before it expires. Usability is checked on every call, so a disabled or
       * demoted account stops working at once.
       *
       * @param identity - The identity API
       * @param user - The run-as username
       * @returns The token, or null when the account is not usable
       */
      const userTokenFor = (identity: IdentityApi, user: string): string | null => {
        if (!identity.listOperatorUsernames().includes(user)) {
          userToken = null;
          return null;
        }
        const now = Date.now();
        if (userToken?.user === user && userToken.expiresAt - USER_TOKEN_REFRESH_MARGIN_MS > now) {
          return userToken.token;
        }
        const minted = identity.mintToken(user, USER_TOKEN_TTL_MS);
        userToken = minted ? { user, token: minted, expiresAt: now + USER_TOKEN_TTL_MS } : null;
        return minted;
      };

      /** Refreshes the warnings when a request finds the run-as user's usability changed. */
      const noteRunAsUsable = (usable: boolean) => {
        if (usable !== runAsUsable) refreshWarnings();
      };

      const loadToken = async () => {
        token = (await ctx.secrets.get(MCP_TOKEN))?.trim() || null;
      };

      await loadToken();
      refreshWarnings();

      ctx.events.on("secrets:changed", async (event) => {
        if (event.type !== "secrets:changed" || event.extensionName !== manifest.name) return;
        await loadToken();
        refreshWarnings();
      });
      ctx.events.on("settings:changed", (event) => {
        if (event.type !== "settings:changed" || event.extensionName !== manifest.name) return;
        refreshWarnings();
      });

      ctx.dynamicItems.register(WORKFLOW_PATTERNS_PROVIDER, () => patternSuggestions(ctx.workflows.names()));
      if (identity) {
        ctx.dynamicItems.register(OPERATOR_USERNAMES_PROVIDER, () => identity.listOperatorUsernames());
        unregisterOwner = identity.registerOwnerCounter(OWNER_KIND, (username) => (username === runAsUser() ? 1 : 0));
      }

      const allowedOrigins = [...new Set([ctx.urls.origin, new URL(ctx.urls.public).origin])];

      const handler = (reqCtx: Context) =>
        handleMcpRequest(
          reqCtx.request,
          {
            token,
            clientAddress: clientAddress(reqCtx.request, reqCtx.server),
            failures,
            allowedOrigins,
            toolDeps: () => {
              if (!identity)
                return { unavailable: "MCP server cannot act as a user (user accounts are not available)" };
              const user = runAsUser();
              if (!user) return { unavailable: "MCP server is not configured (no run-as user)" };
              const runAsToken = userTokenFor(identity, user);
              noteRunAsUsable(runAsToken !== null);
              if (!runAsToken) {
                return {
                  unavailable: `Run-as user "${user}" does not exist, is disabled, is a portal account, or holds the admin role`,
                };
              }
              const patterns = normalizePatterns(ctx.config.get("ALLOWED_WORKFLOWS"));
              const isAllowed = createAllowCheck(patterns);
              const maxResultChars = Number(ctx.config.get("MAX_RESULT_CHARS", DEFAULT_MAX_RESULT_CHARS));
              return {
                client: createWorkflowsClient(`${ctx.urls.origin}/ext/workflows`, runAsToken),
                isAllowed,
                allowsAll: allowsAll(patterns),
                maxResultChars: Number.isFinite(maxResultChars) ? maxResultChars : DEFAULT_MAX_RESULT_CHARS,
                runUrl: (wf, runId) =>
                  `${ctx.urls.public}/#/workflows/${encodeURIComponent(wf)}/runs/${encodeURIComponent(runId)}`,
              };
            },
          },
          { name: "palim", version: manifest.version },
        );

      for (const method of ["POST", "GET", "DELETE"] as const) {
        ctx.routes.register(method, "/mcp", handler, { public: true, parse: "none", rateLimit: false });
      }
      logger.info(`MCP endpoint ready at ${ctx.urls.base}/mcp`);
    },

    async shutdown() {
      unregisterOwner?.();
      unregisterOwner = null;
      token = null;
    },
  };
}

export default createExtension();
