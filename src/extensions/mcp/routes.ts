/**
 * MCP extension HTTP routes.
 *
 * Provides REST endpoints for server CRUD, tool listing, tool execution,
 * and manual sync triggers. All routes are auto-prefixed with `/ext/mcp/`.
 */

import type { ExtensionContext } from "@ext/types";
import { Value } from "@sinclair/typebox/value";
import { connectionProblem } from "./access";
import type { McpClientManager } from "./clientManager";
import {
  deleteServer,
  getAllServers,
  getServer,
  insertServer,
  redactServer,
  restoreRedacted,
  serverUrlError,
  transportConfigError,
  updateServer,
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
 * Checks a transport config against its type and, when it names a
 * connection, that the connection can serve as the server's access.
 *
 * @param ctx - Extension context (connections)
 * @param type - Transport type
 * @param config - Transport config to store
 * @returns The 400 response, or null when the config is fine
 */
function configProblem(ctx: ExtensionContext, type: ServerType, config: TransportConfig): Response | null {
  const error = transportConfigError(type, config);
  if (error) return validationFailed([error]);
  const connection = type === "stdio" ? undefined : (config as { connection?: string }).connection;
  const problem = connection ? connectionProblem(ctx, connection) : null;
  return problem ? validationFailed([{ path: "/config/connection", message: problem }]) : null;
}

/**
 * Registers all HTTP routes for the MCP extension.
 *
 * @param ctx - Extension context for route registration and DB access
 * @param clientManager - The MCP client manager for tool operations
 */
export function registerRoutes(ctx: ExtensionContext, clientManager: McpClientManager): void {
  const db = ctx.db;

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
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    return Response.json(redactServer(server));
  });

  // POST /ext/mcp/servers - add a new server
  ctx.routes.register("POST", "servers", async (elysiaCtx) => {
    const body = await elysiaCtx.request.json();

    if (!Value.Check(AddServerSchema, body)) {
      return validationFailed(Value.Errors(AddServerSchema, body));
    }
    const addProblem = configProblem(ctx, body.type, body.config as TransportConfig);
    if (addProblem) return addProblem;

    // Check for duplicate
    const existing = getServer(db, body.name);
    if (existing) {
      return new Response(JSON.stringify({ error: `Server "${body.name}" already exists` }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      });
    }

    insertServer(db, body.name, body.type, body.config as TransportConfig, body.enabled ?? true);
    let created = getServer(db, body.name);
    if (created?.enabled) {
      // Enabled: generate skills from the server
      try {
        await syncServer(ctx, clientManager, created);
        await ctx.skills.rescan();
      } catch (err) {
        ctx.log.error(`Failed to sync MCP server "${created.name}" on creation:`, err);
      }

      created = getServer(db, created.name);
    }

    return new Response(JSON.stringify(created && redactServer(created)), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  });

  // PUT /ext/mcp/servers/:name - update server config
  ctx.routes.register("PUT", "servers/:name", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;
    const body = await elysiaCtx.request.json();

    const existing = getServer(db, name);
    if (!existing) {
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!Value.Check(UpdateServerSchema, body)) {
      return validationFailed(Value.Errors(UpdateServerSchema, body));
    }
    // A client edits a config it read redacted: "***" keeps the stored value
    const config = body.config && restoreRedacted(body.config as TransportConfig, existing.config);
    if (body.type !== undefined || config !== undefined) {
      const updateProblem = configProblem(ctx, body.type ?? existing.type, config ?? existing.config);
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

    // Handle enable/disable side effects for skill visibility
    if (body.enabled === false && existing.enabled) {
      await clientManager.disconnect(name);
      await removeSkillDir(ctx.paths.data, name);
      // Clear tools_hash so re-enable always regenerates even if tools haven't changed
      updateServer(db, name, { toolsHash: null });
      await ctx.skills.rescan();
    } else if (body.enabled === true && !existing.enabled) {
      // Re-enabled: regenerate skills from the server
      const refreshed = getServer(db, name);
      if (refreshed) {
        try {
          await syncServer(ctx, clientManager, refreshed);
          await ctx.skills.rescan();
        } catch (err) {
          ctx.log.error(`Failed to sync MCP server "${name}" on re-enable:`, err);
        }
      }
    } else if (transportChanged && existing.enabled && body.enabled !== false) {
      // Still enabled with a new transport: regenerate skills against the updated server
      const refreshed = getServer(db, name);
      if (refreshed) {
        try {
          await syncServer(ctx, clientManager, refreshed);
          await ctx.skills.rescan();
        } catch (err) {
          ctx.log.error(`Failed to sync MCP server "${name}" after config update:`, err);
        }
      }
    }

    const updated = getServer(db, name);
    return Response.json(updated && redactServer(updated));
  });

  // DELETE /ext/mcp/servers/:name - remove server + generated skill
  ctx.routes.register("DELETE", "servers/:name", async (elysiaCtx) => {
    const name = (elysiaCtx.params as { name: string }).name;

    const existing = getServer(db, name);
    if (!existing) {
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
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
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    try {
      const tools = await clientManager.listTools(server);
      return Response.json({ server: name, tools });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(JSON.stringify({ error: msg }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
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
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    try {
      const result = await clientManager.callTool(server, body.toolName, body.arguments as Record<string, unknown>);
      return Response.json({
        server: name,
        tool: body.toolName,
        content: result.content,
        isError: result.isError,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return new Response(JSON.stringify({ server: name, tool: body.toolName, error: msg }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      });
    }
  });

  // POST /ext/mcp/import - bulk import from MCP JSON config format
  ctx.routes.register("POST", "/import", async (elysiaCtx) => {
    const body = (await elysiaCtx.request.json()) as Record<string, unknown>;

    // Support both { mcpServers: { ... } } and { servers: { ... } } formats
    const serversObj = (body.mcpServers ?? body.servers ?? body) as Record<string, unknown>;

    if (!serversObj || typeof serversObj !== "object" || Array.isArray(serversObj)) {
      return new Response(
        JSON.stringify({
          error: "Expected an object with server definitions (e.g. { mcpServers: { name: { command, args } } })",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      );
    }

    const results: Array<{ name: string; status: "created" | "skipped" | "error"; reason?: string }> = [];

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
        insertServer(db, name, type, config);

        const created = getServer(db, name);
        if (created?.enabled) {
          try {
            await syncServer(ctx, clientManager, created);
          } catch (err) {
            results.push({ name, status: "error", reason: `Failed to sync: "${String(err)}"` });
            continue;
          }
        }
        results.push({ name, status: "created" });
      } catch (err) {
        results.push({ name, status: "error", reason: err instanceof Error ? err.message : String(err) });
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
      return new Response(JSON.stringify({ error: "Server not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }

    const changed = await syncServer(ctx, clientManager, server);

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
