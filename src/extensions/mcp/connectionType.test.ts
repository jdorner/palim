/**
 * Tests for the `mcp` connection type's OAuth discovery: the challenge of the
 * server, Protected Resource Metadata, authorization server metadata, the
 * PKCE and resource checks, client metadata documents, dynamic client
 * registration and its reuse, and the guarded fetch.
 */

import { describe, expect, test } from "bun:test";
import type { ConnectionOAuthSettings } from "@ext/types";
import type { FetchLike } from "@modelcontextprotocol/client";
import { discoverMcpOAuth, discoveryFetch, mcpConnectionType } from "./connectionType";

const SERVER = "https://mcp.example/mcp";
const ISSUER = "https://auth.example";
const REDIRECT = "https://palim.example/api/connection-oauth/callback";

/** A fake MCP server with its authorization server; records every request. */
function fakeServer(options: {
  challenge?: boolean;
  resource?: string;
  scopesSupported?: string[];
  pkce?: string[];
  registration?: boolean;
  authMethods?: string[];
  clientMetadataDocuments?: boolean;
}) {
  const requests: Array<{ method: string; url: string; body?: string }> = [];
  const fetchFn: FetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    requests.push({ method, url, ...(typeof init?.body === "string" ? { body: init.body } : {}) });
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url === SERVER && method === "POST") {
      return options.challenge === false
        ? new Response("", { status: 401 })
        : new Response("", {
            status: 401,
            headers: {
              "www-authenticate": `Bearer resource_metadata="https://mcp.example/.well-known/oauth-protected-resource/mcp", scope="tools:read"`,
            },
          });
    }
    if (url === "https://mcp.example/.well-known/oauth-protected-resource/mcp") {
      return json({
        resource: options.resource ?? SERVER,
        authorization_servers: [ISSUER],
        ...(options.scopesSupported ? { scopes_supported: options.scopesSupported } : {}),
      });
    }
    if (url === `${ISSUER}/.well-known/oauth-authorization-server`) {
      return json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: options.pkce ?? ["S256"],
        ...(options.registration === false ? {} : { registration_endpoint: `${ISSUER}/register` }),
        ...(options.authMethods ? { token_endpoint_auth_methods_supported: options.authMethods } : {}),
        ...(options.clientMetadataDocuments ? { client_id_metadata_document_supported: true } : {}),
      });
    }
    if (url === `${ISSUER}/register` && method === "POST") {
      return json({ client_id: "registered-1", client_secret: "reg-secret", redirect_uris: [REDIRECT] }, 201);
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchFn, requests };
}

/** The `mcp` type's own settings for a server URL. */
function ownSettings(config: Record<string, unknown> = { url: SERVER }): ConnectionOAuthSettings {
  return mcpConnectionType.authModes.authorizationCode!.oauth!.settings({ config, secrets: {} });
}

const context = { redirectUri: REDIRECT, signal: AbortSignal.timeout(5_000) };
const CLIENT_METADATA_URL = "https://palim.example/api/connection-oauth/client-metadata.json";

describe("mcp connection type", () => {
  test("its own settings are the server as resource, and its host allowed only with the internal network", () => {
    expect(ownSettings({ url: "https://mcp.example/mcp#x", scopes: "a b" })).toMatchObject({
      clientId: "",
      scopes: ["a", "b"],
      resource: SERVER,
      allowHosts: [],
    });
    expect(ownSettings({ url: SERVER, allowPrivateNetwork: true }).allowHosts).toEqual(["mcp.example"]);
  });

  test("discovers the authorization server from the challenge and registers a client", async () => {
    const server = fakeServer({});
    const discovery = await discoverMcpOAuth(ownSettings(), context, server.fetchFn);
    expect(discovery).toMatchObject({
      authUrl: `${ISSUER}/authorize`,
      tokenUrl: `${ISSUER}/token`,
      clientId: "registered-1",
      clientSecret: "reg-secret",
      resource: SERVER,
      extraScopes: ["tools:read"],
    });
    const registration = server.requests.find((r) => r.url === `${ISSUER}/register`);
    expect(JSON.parse(registration!.body!)).toMatchObject({
      client_name: "Palim",
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      token_endpoint_auth_method: "none",
      scope: "tools:read",
    });
    expect(JSON.parse(discovery.registration!)).toMatchObject({ issuer: ISSUER, redirectUri: REDIRECT });
  });

  test("reuses the previous client for the same issuer and redirect URI, and registers anew otherwise", async () => {
    const first = await discoverMcpOAuth(ownSettings(), context, fakeServer({}).fetchFn);
    const previous = { ...first, clientId: "kept-client" };

    const reuse = fakeServer({});
    const again = await discoverMcpOAuth(ownSettings(), { ...context, previous }, reuse.fetchFn);
    expect(again).toMatchObject({ clientId: "kept-client", clientSecret: "reg-secret" });
    expect(reuse.requests.some((r) => r.url === `${ISSUER}/register`)).toBe(false);

    const moved = fakeServer({});
    const other = await discoverMcpOAuth(
      ownSettings(),
      { ...context, redirectUri: "https://other.example/cb", previous },
      moved.fetchFn,
    );
    expect(other.clientId).toBe("registered-1");
  });

  test("uses the client metadata document as client ID when the server supports it", async () => {
    const server = fakeServer({ clientMetadataDocuments: true });
    const previous = { clientId: "registered-old", clientSecret: "old-secret", registration: "{}" };
    const discovery = await discoverMcpOAuth(
      ownSettings(),
      { ...context, clientMetadataUrl: CLIENT_METADATA_URL, previous },
      server.fetchFn,
    );
    expect(discovery).toMatchObject({ authUrl: `${ISSUER}/authorize`, clientId: CLIENT_METADATA_URL });
    expect(discovery.clientSecret).toBeUndefined();
    expect(discovery.registration).toBeUndefined();
    expect(server.requests.some((r) => r.url === `${ISSUER}/register`)).toBe(false);
  });

  test("registers a client when the server or Palim lacks client metadata documents", async () => {
    const unsupported = await discoverMcpOAuth(
      ownSettings(),
      { ...context, clientMetadataUrl: CLIENT_METADATA_URL },
      fakeServer({}).fetchFn,
    );
    expect(unsupported.clientId).toBe("registered-1");

    const noDocument = await discoverMcpOAuth(
      ownSettings(),
      context,
      fakeServer({ clientMetadataDocuments: true }).fetchFn,
    );
    expect(noDocument.clientId).toBe("registered-1");

    const notHttps = await discoverMcpOAuth(
      ownSettings(),
      { ...context, clientMetadataUrl: "http://palim.example/api/connection-oauth/client-metadata.json" },
      fakeServer({ clientMetadataDocuments: true }).fetchFn,
    );
    expect(notHttps.clientId).toBe("registered-1");
  });

  test("names client metadata documents when neither they nor registration are possible", async () => {
    const server = fakeServer({ clientMetadataDocuments: true, registration: false });
    await expect(discoverMcpOAuth(ownSettings(), context, server.fetchFn)).rejects.toThrow(/https WEB_PUBLIC_URL/);
  });

  test("uses a pre-registered client and the connection's own scopes without registering", async () => {
    const server = fakeServer({});
    const discovery = await discoverMcpOAuth(
      ownSettings({ url: SERVER, clientId: "my-client", scopes: "custom" }),
      context,
      server.fetchFn,
    );
    expect(discovery.clientId).toBeUndefined();
    expect(discovery.extraScopes).toEqual([]);
    expect(server.requests.some((r) => r.url === `${ISSUER}/register`)).toBe(false);
  });

  test("falls back to the well-known metadata and its scopes without a challenge", async () => {
    const server = fakeServer({ challenge: false, scopesSupported: ["read", "write"] });
    const discovery = await discoverMcpOAuth(ownSettings(), context, server.fetchFn);
    expect(discovery).toMatchObject({ clientId: "registered-1", extraScopes: ["read", "write"] });
  });

  test("refuses a server without PKCE S256, without registration, or with metadata for another resource", async () => {
    const noPkce = await discoverMcpOAuth(ownSettings(), context, fakeServer({ pkce: ["plain"] }).fetchFn).catch(
      (e) => e,
    );
    expect(noPkce.message).toContain("PKCE");

    const noRegistration = await discoverMcpOAuth(
      ownSettings(),
      context,
      fakeServer({ registration: false }).fetchFn,
    ).catch((e) => e);
    expect(noRegistration.message).toContain("dynamic client registration");

    const otherResource = await discoverMcpOAuth(
      ownSettings(),
      context,
      fakeServer({ resource: "https://elsewhere.example/mcp" }).fetchFn,
    ).catch((e) => e);
    expect(otherResource.message).toContain("not for");
  });

  test("registers with client_secret_post when the server does not take public clients", async () => {
    const server = fakeServer({ authMethods: ["client_secret_basic", "client_secret_post"] });
    await discoverMcpOAuth(ownSettings(), context, server.fetchFn);
    const registration = server.requests.find((r) => r.url === `${ISSUER}/register`);
    expect(JSON.parse(registration!.body!).token_endpoint_auth_method).toBe("client_secret_post");
  });

  test("the guarded fetch refuses private addresses that are not allowed", async () => {
    const err = await discoveryFetch([])("http://127.0.0.1:9/x").catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).toMatch(/127\.0\.0\.1|private|blocked|refused/i);
  });

  test("hands out the server URL with the access token as bearer", async () => {
    const access = await mcpConnectionType.httpAccess!({
      name: "remote",
      type: "mcp",
      authMode: "authorizationCode",
      config: { url: SERVER },
      secrets: {},
      oauth: { accessToken: "at", scopes: [] },
    });
    expect(access).toEqual({ baseUrl: SERVER, headers: { Authorization: "Bearer at" }, query: {} });
  });
});
