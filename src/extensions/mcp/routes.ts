/**
 * MCP extension HTTP routes.
 *
 * Provides REST endpoints for server CRUD, tool listing, tool execution,
 * and manual sync triggers. All routes are auto-prefixed with `/ext/mcp/`.
 */

import { findPrivateTarget, type HostResolver, privateTargetMessage } from "@ext/sdk";
import type { ExtensionContext } from "@ext/types";
import { Value } from "@sinclair/typebox/value";
import { connectionProblem } from "./access";
import type { McpClientManager } from "./clientManager";
import {
  deleteServer,
  getAllServers,
  getServer,
  insertServer,
  ownUrl,
  redactServer,
  restoreRedacted,
  serverUrlError,
  transportConfigError,
  updateServer,
  withNetworkSetting,
} from "./config";
import { removeSkillDir, syncServer } from "./skillGenerator";
import type { ServerType, TransportConfig } from "./types";
import { AddServerSchema, CallToolSchema, UpdateServerSchema } from "./types";

/**
 * Builds the 400 response for a request body that fails validation. The
 * `error` text names the first failed check, which is what the UI shows.
 *
 * @param errors - Failed checks, each with the JSON path of the value and a message
 * @returns A JSON response `{ error, details }`
 */
function validationFailed(errors: Iterable<{ path: string; message: string }>): Response {
  const details = [...errors].map((e) => ({ path: e.path, message: e.message }));
  const first = details[0];
  const error = first ? `Validation failed: ${first.path || "/"}: ${first.message}` : "Validation failed";
  return Response.json({ error, details }, { status: 400 });
}

/**
 * Builds an error response.
 *
 * @param status - HTTP status
 * @param error - The message, which the UI shows
 * @returns A JSON response `{ error }`
 */
function errorResponse(status: number, error: string): Response {
  return Response.json({ error }, { status });
}

/** The 404 response for an unknown server name. */
function serverNotFound(): Response {
  return errorResponse(404, "Server not found");
}

/** The 409 response for a server that is switched off: it is never connected to. */
function serverDisabled(name: string): Response {
  return errorResponse(409, `MCP server "${name}" is disabled`);
}

/** The message of a thrown value. */
function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Checks a transport config against its type and, when it names a
 * connection, that the connection can serve as the server's access. An own
 * address in the internal network needs `allowPrivateNetwork`; a name that
 * does not resolve passes, as every request is checked again.
 *
 * @param ctx - Extension context (connections)
 * @param type - Transport type
 * @param config - Transport config to store
 * @param resolveHost - Hostname resolver (tests)
 * @returns The 400 response, or null when the config is fine
 */
async function configProblem(
  ctx: ExtensionContext,
  type: ServerType,
  config: TransportConfig,
  resolveHost?: HostResolver,
): Promise<Response | null> {
  const error = transportConfigError(type, config);
  if (error) return validationFailed([error]);
  const connection = type === "stdio" ? undefined : (config as { connection?: string }).connection;
  const problem = connection ? connectionProblem(ctx, connection) : null;
  if (problem) return validationFailed([{ path: "/config/connection", message: problem }]);

  const url = ownUrl(type, config);
  if (url === null || (config as { allowPrivateNetwork?: boolean }).allowPrivateNetwork === true) return null;
  const target = await findPrivateTarget(url, resolveHost);
  return target ? errorResponse(400, privateTargetMessage(target)) : null;
}

/**
 * Registers all HTTP routes for the MCP extension.
 *
 * @param ctx - Extension context for route registration and DB access
 * @param clientManager - The MCP client manager for tool operations
 * @param resolveHost - Hostname resolver for the internal network check (tests)
 */
export function registerRoutes(
  ctx: ExtensionContext,
  clientManager: McpClientManager,
  resolveHost?: HostResolver,
): void {
  const db = ctx.db;

  /**
   * Regenerates a server's skill and makes it available. The server is saved
   * by then, so a failure is logged and does not fail the request; a failed
   * sync is recorded as the server's `lastError`.
   */
  async function syncAndRescan(name: string): Promise<void> {
    const server = getServer(db, name);
    if (!server) return;
    try {
      await syncServer(ctx, clientManager, server);
      await ctx.skills.rescan();
    } catch (err) {
      ctx.log.error(`Failed to update the skill of MCP server "${name}":`, err);
    }
  }

  // GET /ext/mcp/servers - list all configured servers
  ctx.routes.register("GET", "servers", async () => {
    const servers = getAllServers(db);
    return Response.json({
      servers: servers.map((s) => ({
        name: s.name,
        type: s.type,
        enabled: s.enabled,
        toolsHash: s.toolsHash,
        lastSyncedAt: s.lastSyncedAt,
        lastError: s.lastError,
      })),
    });
  });

  // GET /ext/mcp/servers/:name - server definition with transport config; env and header values redacted
  ctx.routes.register("GET", "servers/:name", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;

    const server = getServer(db, name);
    if (!server) {
      return serverNotFound();
    }

    return Response.json(redactServer(server));
  });

  // POST /ext/mcp/servers - add a new server
  ctx.routes.register("POST", "servers", async (elysiaCtx) => {
    const body = await elysiaCtx.request.json();

    if (!Value.Check(AddServerSchema, body)) {
      return validationFailed(Value.Errors(AddServerSchema, body));
    }
    const addConfig = withNetworkSetting(body.type, body.config as TransportConfig);
    const addProblem = await configProblem(ctx, body.type, addConfig, resolveHost);
    if (addProblem) return addProblem;

    // Check for duplicate
    const existing = getServer(db, body.name);
    if (existing) {
      return errorResponse(409, `Server "${body.name}" already exists`);
    }

    const enabled = body.enabled ?? true;
    insertServer(db, body.name, body.type, addConfig, enabled);
    if (enabled) await syncAndRescan(body.name);

    const created = getServer(db, body.name);
    return Response.json(created && redactServer(created), { status: 201 });
  });

  // PUT /ext/mcp/servers/:name - update server config
  ctx.routes.register("PUT", "servers/:name", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;
    const body = await elysiaCtx.request.json();

    const existing = getServer(db, name);
    if (!existing) {
      return serverNotFound();
    }

    if (!Value.Check(UpdateServerSchema, body)) {
      return validationFailed(Value.Errors(UpdateServerSchema, body));
    }
    // A client edits a config it read redacted: "***" keeps the stored value
    const config =
      body.config &&
      withNetworkSetting(body.type ?? existing.type, restoreRedacted(body.config as TransportConfig, existing.config));
    if (body.type !== undefined || config !== undefined) {
      const updateProblem = await configProblem(
        ctx,
        body.type ?? existing.type,
        config ?? existing.config,
        resolveHost,
      );
      if (updateProblem) return updateProblem;
    }
    updateServer(db, name, { type: body.type, config, enabled: body.enabled });

    const transportChanged =
      (body.type !== undefined && body.type !== existing.type) ||
      (config !== undefined && JSON.stringify(config) !== JSON.stringify(existing.config));

    // Drop the cached connection so the next use picks up the new transport config
    if (transportChanged) {
      await clientManager.disconnect(name);
    }

    const enabled = body.enabled ?? existing.enabled;
    if (!enabled && existing.enabled) {
      await clientManager.disconnect(name);
      await removeSkillDir(ctx.paths.data, name);
      // Clear tools_hash so re-enable always regenerates even if tools haven't changed
      updateServer(db, name, { toolsHash: null });
      await ctx.skills.rescan();
    } else if (enabled && (!existing.enabled || transportChanged)) {
      // Enabled again, or reachable another way: regenerate the skill from the server
      await syncAndRescan(name);
    }

    const updated = getServer(db, name);
    return Response.json(updated && redactServer(updated));
  });

  // DELETE /ext/mcp/servers/:name - remove server + generated skill
  ctx.routes.register("DELETE", "servers/:name", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;

    const existing = getServer(db, name);
    if (!existing) {
      return serverNotFound();
    }

    // Disconnect if connected
    await clientManager.disconnect(name);

    // Delete from DB
    deleteServer(db, name);

    // Remove generated skill directory
    await removeSkillDir(ctx.paths.data, name);

    // Trigger skill rescan
    await ctx.skills.rescan();

    return Response.json({ success: true, deleted: name });
  });

  // GET /ext/mcp/servers/:name/tools - return tool list
  ctx.routes.register("GET", "servers/:name/tools", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;

    const server = getServer(db, name);
    if (!server) {
      return serverNotFound();
    }
    if (!server.enabled) return serverDisabled(name);

    try {
      const tools = await clientManager.listTools(server);
      return Response.json({ server: name, tools });
    } catch (err) {
      return errorResponse(502, errorMessage(err));
    }
  });

  // POST /ext/mcp/servers/:name/call - execute a tool
  ctx.routes.register("POST", "servers/:name/call", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;
    const body = await elysiaCtx.request.json();

    if (!Value.Check(CallToolSchema, body)) {
      return validationFailed(Value.Errors(CallToolSchema, body));
    }

    const server = getServer(db, name);
    if (!server) {
      return serverNotFound();
    }
    if (!server.enabled) return serverDisabled(name);

    try {
      const result = await clientManager.callTool(server, body.toolName, body.arguments as Record<string, unknown>);
      return Response.json({
        server: name,
        tool: body.toolName,
        content: result.content,
        isError: result.isError,
      });
    } catch (err) {
      return Response.json({ server: name, tool: body.toolName, error: errorMessage(err) }, { status: 502 });
    }
  });

  // POST /ext/mcp/import - bulk import from MCP JSON config format
  ctx.routes.register("POST", "/import", async (elysiaCtx) => {
    const body = (await elysiaCtx.request.json()) as Record<string, unknown>;

    // Support both { mcpServers: { ... } } and { servers: { ... } } formats
    const serversObj = (body.mcpServers ?? body.servers ?? body) as Record<string, unknown>;

    if (!serversObj || typeof serversObj !== "object" || Array.isArray(serversObj)) {
      return errorResponse(
        400,
        "Expected an object with server definitions (e.g. { mcpServers: { name: { command, args } } })",
      );
    }

    // `syncError`: the server was added, but its tools could not be read.
    const results: Array<{
      name: string;
      status: "created" | "skipped" | "error";
      reason?: string;
      syncError?: string;
    }> = [];

    for (const [name, rawConfig] of Object.entries(serversObj)) {
      // Validate name format
      if (!/^[a-z][a-z0-9-]*$/.test(name)) {
        results.push({
          name,
          status: "error",
          reason: "Invalid name format (must be lowercase alphanumeric + hyphens)",
        });
        continue;
      }

      // Skip if already exists
      const existing = getServer(db, name);
      if (existing) {
        results.push({ name, status: "skipped", reason: "Already exists" });
        continue;
      }

      const cfg = rawConfig as Record<string, unknown>;

      // Determine type and build config
      let type: "stdio" | "streamable-http" | "sse";
      let config: TransportConfig;

      if (cfg.command) {
        type = "stdio";
        config = {
          command: cfg.command as string,
          args: (cfg.args as string[]) ?? [],
          env: (cfg.env as Record<string, string>) ?? undefined,
          cwd: (cfg.cwd as string) ?? undefined,
        };
      } else if (cfg.url && cfg.type === "sse") {
        type = "sse";
        config = {
          url: cfg.url as string,
          headers: (cfg.headers as Record<string, string>) ?? undefined,
        };
      } else if (cfg.url) {
        type = "streamable-http";
        config = {
          url: cfg.url as string,
          headers: (cfg.headers as Record<string, string>) ?? undefined,
        };
      } else {
        results.push({ name, status: "error", reason: "Cannot determine transport type (need 'command' or 'url')" });
        continue;
      }

      const importUrlError = serverUrlError(config);
      if (importUrlError) {
        results.push({ name, status: "error", reason: importUrlError });
        continue;
      }

      try {
        // An internal address without `allowPrivateNetwork` is stored too; its sync reports the refusal
        const allowPrivateNetwork = cfg.allowPrivateNetwork === true;
        insertServer(db, name, type, withNetworkSetting(type, { ...config, allowPrivateNetwork } as TransportConfig));

        const created = getServer(db, name);
        const syncError = created?.enabled ? (await syncServer(ctx, clientManager, created)).error : null;
        results.push({ name, status: "created", ...(syncError !== null ? { syncError } : {}) });
      } catch (err) {
        results.push({ name, status: "error", reason: errorMessage(err) });
      }
    }

    // Trigger a single skill rescan at the end
    await ctx.skills.rescan();

    const created = results.filter((r) => r.status === "created").length;
    return Response.json({ imported: created, results });
  });

  // POST /ext/mcp/servers/:name/sync - manual resync trigger
  ctx.routes.register("POST", "servers/:name/sync", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;

    const server = getServer(db, name);
    if (!server) {
      return serverNotFound();
    }
    // A sync would bring back the skill that disabling removed
    if (!server.enabled) return serverDisabled(name);

    const { changed } = await syncServer(ctx, clientManager, server);

    if (changed) {
      await ctx.skills.rescan();
    }

    // Re-read to get updated state
    const updated = getServer(db, name);

    return Response.json({
      server: name,
      changed,
      toolsHash: updated?.toolsHash,
      lastSyncedAt: updated?.lastSyncedAt,
      lastError: updated?.lastError,
    });
  });
}
