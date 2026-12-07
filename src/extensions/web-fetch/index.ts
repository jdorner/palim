/**
 * Web Fetch extension - provides the agent with the ability to fetch
 * and read webpages via the `web` and `curl` sandbox commands.
 *
 * Requests go through the SDK's `safeFetch`, which refuses private, loopback
 * and link-local targets. The `allowHosts` setting lets an administrator
 * allow specific internal hosts; the skill script reads it from the
 * `GET /allow-hosts` route on every request.
 *
 * `curl --connection <name>` sends a request with a connection's access data.
 * The script cannot hold that data, so it posts the request to the
 * `POST /connection-request` route, which resolves the connection as the
 * consumer `agent:sandbox` on the host and answers only the response. `GET
 * /connections` lists the connections the agent may use.
 */

import { allowHostsFromSetting, formatValidationErrors } from "@ext/sdk";
import type { Extension, ExtensionContext, ExtensionManifest } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import {
  agentConnections,
  ConnectionRequestError,
  ConnectionRequestSchema,
  performConnectionRequest,
} from "./connectionRequest";
import { MAX_BYTES, MAX_REDIRECTS, TIMEOUT_MS, USER_AGENT } from "./limits";

const manifest = {
  name: "web-fetch",
  version: "1.3.0",
  description: "Fetch and read webpages",
  settingsSchema: Type.Object({
    allowHosts: Type.Array(Type.String(), {
      title: "Allowed internal hosts",
      description:
        "Private or loopback targets the agent may fetch: hostnames (llm.lan), domain suffixes (.corp.example), IPs or CIDR ranges (192.168.1.0/24). Everything else on the local network is refused.",
      default: [],
    }),
  }),
} satisfies ExtensionManifest;

/**
 * Creates a fresh Web Fetch extension instance.
 *
 * @returns An {@link Extension} object ready to be loaded by the registry
 */
export function createExtension(): Extension {
  return {
    manifest,

    async initialize(ctx: ExtensionContext) {
      ctx.routes.register("GET", "/allow-hosts", () =>
        Response.json({ allowHosts: allowHostsFromSetting(ctx.config.get("ALLOW_HOSTS")) }),
      );

      ctx.routes.register("GET", "/connections", () =>
        Response.json({ connections: agentConnections(ctx.connections.list()) }),
      );

      ctx.routes.register("POST", "/connection-request", async (reqCtx) => {
        const body = reqCtx.body;
        if (!Value.Check(ConnectionRequestSchema, body)) {
          return Response.json(
            { error: `Invalid request: ${formatValidationErrors(ConnectionRequestSchema, body)}` },
            { status: 400 },
          );
        }
        // The vault audits each secret read as `agent:sandbox`; this line adds who ran the agent and what it sent.
        const user = ctx.auth.requestUsername(reqCtx.request) ?? "system";
        ctx.log.info(`Agent (${user}) uses connection "${body.connection}": ${body.method} ${body.path}`);
        try {
          const response = await performConnectionRequest(body, {
            resolve: (name, consumer) => ctx.connections.resolve(name, { consumer }),
            allowHosts: allowHostsFromSetting(ctx.config.get("ALLOW_HOSTS")),
            userAgent: USER_AGENT,
            maxBytes: MAX_BYTES,
            timeoutMs: TIMEOUT_MS,
            maxRedirects: MAX_REDIRECTS,
          });
          return Response.json(response);
        } catch (err) {
          if (err instanceof ConnectionRequestError) {
            ctx.log.warn(`Agent (${user}) request with connection "${body.connection}" failed: ${err.message}`);
            return Response.json({ error: err.message }, { status: err.status });
          }
          throw err;
        }
      });
    },

    async shutdown() {},
  };
}

export default createExtension();
