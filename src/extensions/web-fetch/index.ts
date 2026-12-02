/**
 * Web Fetch extension - provides the agent with the ability to fetch
 * and read webpages via the `web` and `curl` sandbox commands.
 *
 * Requests go through the SDK's `safeFetch`, which refuses private, loopback
 * and link-local targets. The `allowHosts` setting lets an administrator
 * allow specific internal hosts; the skill script reads it from the
 * `GET /allow-hosts` route on every request.
 */

import { allowHostsFromSetting } from "@ext/sdk";
import type { Extension, ExtensionContext, ExtensionManifest } from "@ext/types";
import { Type } from "@sinclair/typebox";

const manifest = {
  name: "web-fetch",
  version: "1.2.0",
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
    },

    async shutdown() {},
  };
}

export default createExtension();
