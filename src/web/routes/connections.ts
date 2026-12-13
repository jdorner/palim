/**
 * Connection routes: list, create, change, delete and test connections, list
 * the connection types, and find what uses a connection (workflow steps and
 * what extensions report, e.g. MCP servers).
 *
 * Reading is open to every operator (no secret value is ever returned); writes
 * and tests need `secrets:write` (see `authorize.ts`), because a connection's
 * access data lives in the secret vault.
 *
 * Handles:
 * - `GET /api/connection-types` - Available connection types (fields as JSON Schema)
 * - `GET /api/connections` - All connections, plus whether the vault is available
 * - `GET /api/connections/:name` - One connection
 * - `GET /api/connections/:name/usage` - Workflow steps and extension items that use the connection
 * - `POST /api/connections` - Create a connection (409 if the name is taken)
 * - `PUT /api/connections/:name` - Change a connection (absent secrets are kept)
 * - `POST /api/connections/:name/consumers` - Allow more consumer patterns, keeping everything else
 * - `DELETE /api/connections/:name` - Delete a connection (409 while something uses it, unless `confirm=true`)
 * - `POST /api/connections/:name/test` - Test a connection and store the result
 */

import path from "node:path";
import type { ConnectionUsageItem, ExtensionConnectionUsage } from "@shared/connections";
import { Type } from "@sinclair/typebox";
import { WORK_DIR } from "@src/config";
import { ConnectionError, type ConnectionService, type ConnectionWrite } from "@src/connections/service";
import { serializeConnectionType } from "@src/connections/typeRegistry";
import { findConnectionUsages, type StepSchemaLookup } from "@src/extensions/core/workflows/connectionReferenceCheck";
import { loadDagWorkflows } from "@src/extensions/core/workflows/dagLoader";
import { mainLogger as log } from "@src/utils/logger";
import { Elysia } from "elysia";
import { getPrincipal } from "../auth";

/** Body fields shared by create and update. */
const writeFields = {
  type: Type.String({ minLength: 1, description: "Connection type identifier" }),
  authMode: Type.String({ minLength: 1, description: "Sign-in method of the type" }),
  description: Type.Optional(Type.Union([Type.String(), Type.Null()], { description: "Description (null clears)" })),
  config: Type.Record(Type.String(), Type.Unknown(), { description: "Plain (non-secret) settings" }),
  secrets: Type.Optional(
    Type.Record(Type.String(), Type.Union([Type.String(), Type.Null()]), {
      description: "Secret settings; absent keys keep their value, null clears an optional one",
    }),
  ),
  consumers: Type.Array(Type.String(), { description: "Consumer patterns allowed to use the access data" }),
};

/** Request body of `POST /api/connections`. */
const CreateBody = Type.Object({
  name: Type.String({ minLength: 1, description: "Unique connection name" }),
  ...writeFields,
});

/** Request body of `PUT /api/connections/:name`. */
const UpdateBody = Type.Object(writeFields);

/** Request body of `POST /api/connections/:name/consumers`. */
const AllowConsumersBody = Type.Object({
  patterns: Type.Array(Type.String({ minLength: 1 }), {
    minItems: 1,
    maxItems: 50,
    description: "Consumer patterns to allow; ones the connection already grants are skipped",
  }),
});

/** Path parameters naming a connection. */
const NameParams = Type.Object({ name: Type.String({ minLength: 1, description: "Connection name" }) });

/** Query of `DELETE /api/connections/:name`. */
const DeleteQuery = Type.Object({
  confirm: Type.Optional(Type.Boolean({ description: "Delete even though something uses the connection" })),
});

/**
 * Consumer identity of the request's user, for the vault audit log.
 *
 * @param request - The incoming request
 * @returns `user:<username>`, or `admin:web` when no principal is attached
 */
function actorOf(request: Request): string {
  const username = getPrincipal(request)?.user.username;
  return username ? `user:${username}` : "admin:web";
}

/** A connection usage provider of an extension, with the extension's name. */
export interface NamedUsageProvider {
  /** Name of the extension that registered the provider. */
  extensionName: string;
  /** Reports what of the extension uses a connection. */
  provider: (connection: string) => ConnectionUsageItem[] | Promise<ConnectionUsageItem[]>;
}

/**
 * Asks the extensions' usage providers what uses a connection. A provider that
 * fails is logged and skipped; an item without a label or with a route that is
 * not an app path (`/...`) is dropped or loses the route.
 *
 * @param name - Connection name
 * @param providers - The providers of the active extensions
 * @returns The reported items, in provider order
 */
export async function extensionUsagesOf(
  name: string,
  providers: readonly NamedUsageProvider[],
): Promise<ExtensionConnectionUsage[]> {
  const usages: ExtensionConnectionUsage[] = [];
  for (const { extensionName, provider } of providers) {
    try {
      const items = await provider(name);
      for (const item of Array.isArray(items) ? items : []) {
        if (typeof item?.label !== "string" || item.label === "") continue;
        const route = typeof item.route === "string" && /^\/(?!\/)/.test(item.route) ? item.route : undefined;
        usages.push({ extension: extensionName, label: item.label, ...(route ? { route } : {}) });
      }
    } catch (err) {
      log.warn(`Connection usage provider of extension "${extensionName}" failed:`, err);
    }
  }
  return usages;
}

/**
 * Loads what uses a connection: workflow steps and the items extensions report.
 *
 * @param name - Connection name
 * @param stepSchema - Config schema lookup of the step types
 * @param providers - The usage providers of the active extensions
 * @returns The using workflow steps and extension items
 */
async function usagesOf(name: string, stepSchema: StepSchemaLookup, providers: readonly NamedUsageProvider[]) {
  const definitions = await loadDagWorkflows(path.join(WORK_DIR, "workflows"), log);
  return {
    usages: findConnectionUsages(definitions.values(), name, stepSchema),
    extensionUsages: await extensionUsagesOf(name, providers),
  };
}

/**
 * Creates the connection route group.
 *
 * @param getService - Getter for the connection service (undefined before boot wires it)
 * @param stepSchema - Config schema lookup of the step types, to find the fields that name a connection
 * @param usageProviders - Getter for the connection usage providers of the active extensions
 * @returns Elysia plugin with the connection routes
 */
export function connectionRoutes(
  getService: () => ConnectionService | undefined,
  stepSchema: StepSchemaLookup = () => undefined,
  usageProviders: () => readonly NamedUsageProvider[] = () => [],
) {
  /**
   * Runs a handler with the service, answering 503 without one and mapping a
   * {@link ConnectionError} to its status.
   *
   * @param handler - The work to do
   * @returns The handler's result, or an error response
   */
  async function withService<T>(handler: (service: ConnectionService) => T | Promise<T>): Promise<T | Response> {
    const service = getService();
    if (!service) return Response.json({ error: "Connections not available" }, { status: 503 });
    try {
      return await handler(service);
    } catch (err) {
      if (err instanceof ConnectionError) return Response.json({ error: err.message }, { status: err.status });
      throw err;
    }
  }

  /**
   * A 404 response for an unknown connection.
   *
   * @param name - The requested name
   * @returns The response
   */
  const notFound = (name: string) => Response.json({ error: `Connection not found: ${name}` }, { status: 404 });

  return new Elysia()
    .get("/api/connection-types", () =>
      withService((service) => ({ types: service.types.list().map(serializeConnectionType) })),
    )
    .get("/api/connections", () =>
      withService((service) => ({ connections: service.list(), vaultAvailable: service.vaultAvailable() })),
    )
    .get(
      "/api/connections/:name",
      ({ params }) => withService((service) => service.get(params.name) ?? notFound(params.name)),
      { params: NameParams },
    )
    .get(
      "/api/connections/:name/usage",
      ({ params }) =>
        withService(async (service) => {
          if (!service.get(params.name)) return notFound(params.name);
          return usagesOf(params.name, stepSchema, usageProviders());
        }),
      { params: NameParams },
    )
    .post(
      "/api/connections",
      ({ body, request }) =>
        withService(async (service) => {
          const { name, ...input } = body;
          const connection = await service.create(name, input as ConnectionWrite, actorOf(request));
          return Response.json(connection, { status: 201 });
        }),
      { body: CreateBody },
    )
    .put(
      "/api/connections/:name",
      ({ params, body, request }) =>
        withService((service) => service.update(params.name, body as ConnectionWrite, actorOf(request))),
      { params: NameParams, body: UpdateBody },
    )
    .post(
      "/api/connections/:name/consumers",
      ({ params, body, request }) =>
        withService((service) => service.allowConsumers(params.name, body.patterns, actorOf(request))),
      { params: NameParams, body: AllowConsumersBody },
    )
    .delete(
      "/api/connections/:name",
      ({ params, query, request }) =>
        withService(async (service) => {
          if (!service.get(params.name)) return notFound(params.name);
          if (query.confirm !== true) {
            const found = await usagesOf(params.name, stepSchema, usageProviders());
            if (found.usages.length > 0 || found.extensionUsages.length > 0) {
              return Response.json({ requiresConfirmation: true, ...found }, { status: 409 });
            }
          }
          service.remove(params.name, actorOf(request));
          return { success: true };
        }),
      { params: NameParams, query: DeleteQuery },
    )
    .post(
      "/api/connections/:name/test",
      ({ params }) =>
        withService(async (service) => {
          const result = await service.test(params.name);
          return { result, connection: service.get(params.name) };
        }),
      { params: NameParams },
    );
}
