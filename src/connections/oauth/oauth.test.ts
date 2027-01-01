/**
 * Tests for OAuth2 connections: the sign-in flows, token storage, refresh
 * (cache, one refresh at a time, rotation), the `needs_reauth` and
 * `missing_scopes` states, and the provider templates.
 */

import { describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { SecretVault } from "@src/secrets/vault";
import { createTestDb } from "@src/test/db";
import { callbackTarget, connectionOAuthRoutes } from "@src/web/routes/connectionOAuth";
import { ConnectionError, ConnectionService, type ConnectionWrite } from "../service";
import { ConnectionTypeRegistry } from "../typeRegistry";
import type { ConnectionOAuthDiscoverContext, ConnectionOAuthDiscovery, ConnectionTypeDefinition } from "../types";
import { oauthClientMetadataDocument, oauthClientMetadataUrl } from "./clientMetadata";
import {
  buildAuthUrl,
  type OAuthHttp,
  type OAuthRequest,
  parseRedirectedUrl,
  pollDeviceCode,
  splitScopes,
} from "./protocol";
import { OAuthSignIn } from "./signIn";
import { OAUTH_SECRET_KEYS } from "./tokens";

const ACTOR = "user:admin";
const REDIRECT = "https://palim.example/api/connection-oauth/callback";

/** A fake token endpoint: answers by URL and grant, and records every request. */
class FakeProvider {
  readonly requests: Array<{ url: string; form: URLSearchParams }> = [];
  /** Answers per grant type (or URL for the device endpoint), used in order; the last one repeats. */
  readonly answers = new Map<string, Array<{ status: number; body: Record<string, unknown> }>>();
  /** Delays answers until released, to test concurrent refreshes. */
  gate: Promise<void> | null = null;

  answer(key: string, ...bodies: Array<Record<string, unknown> | { status: number; body: Record<string, unknown> }>) {
    this.answers.set(
      key,
      bodies.map((body) => ("status" in body && "body" in body ? (body as never) : { status: 200, body })),
    );
  }

  readonly http: OAuthHttp = async (request: OAuthRequest) => {
    const form = new URLSearchParams(request.body);
    this.requests.push({ url: request.url, form });
    if (this.gate) await this.gate;
    const key = form.get("grant_type") ?? request.url;
    const list = this.answers.get(key) ?? [];
    const next = list.length > 1 ? list.shift()! : list[0];
    if (!next) return { status: 500, text: "no answer configured" };
    return { status: next.status, text: JSON.stringify(next.body) };
  };

  count(grant: string): number {
    return this.requests.filter((r) => r.form.get("grant_type") === grant).length;
  }
}

/** An ID token with the given claims (unsigned; only the payload is read). */
function idToken(claims: Record<string, unknown>): string {
  return `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
}

async function setup(types = new ConnectionTypeRegistry(), options: { clientMetadataUrl?: string } = {}) {
  const db = createTestDb();
  const vault = await SecretVault.create({ database: db, masterKey: Buffer.alloc(32, 7) });
  const provider = new FakeProvider();
  let clock = 1_000_000;
  const now = () => clock;
  const service = new ConnectionService(db, () => vault, types, {
    resolveHost: async () => [],
    oauthHttp: provider.http,
    now,
  });
  const signIn = new OAuthSignIn({
    service,
    http: provider.http,
    redirectUri: () => REDIRECT,
    clientMetadataUrl: () => options.clientMetadataUrl,
    now,
  });
  return {
    db,
    vault,
    provider,
    service,
    signIn,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const microsoft: ConnectionWrite = {
  type: "microsoft",
  authMode: "authorizationCode",
  config: { tenant: "contoso.example", clientId: "app-1", scopes: "User.Read Mail.Read" },
  secrets: { clientSecret: "shh" },
  consumers: ["workflow:mail"],
};

/** Runs an authorization-code sign-in through the callback and returns its result. */
async function signInWithCode(ctx: Awaited<ReturnType<typeof setup>>, name: string, extend = false) {
  const start = await ctx.signIn.start(name, { extend });
  if (start.kind !== "redirect") throw new Error("expected a redirect");
  return { start, result: await ctx.signIn.completeCode({ code: "the-code", state: start.state }) };
}

describe("protocol helpers", () => {
  test("splitScopes handles spaces, commas and duplicates", () => {
    expect(splitScopes("repo, user  repo")).toEqual(["repo", "user"]);
    expect(splitScopes(undefined)).toEqual([]);
  });

  test("buildAuthUrl keeps the endpoint's own query and adds PKCE", () => {
    const url = new URL(
      buildAuthUrl({
        authUrl: "https://id.example/authorize?tenant=x",
        clientId: "c",
        redirectUri: REDIRECT,
        scopes: ["a", "b"],
        state: "s",
        challenge: "ch",
        params: { prompt: "consent" },
      }),
    );
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      tenant: "x",
      client_id: "c",
      response_type: "code",
      scope: "a b",
      code_challenge: "ch",
      code_challenge_method: "S256",
      prompt: "consent",
    });
  });

  test("parseRedirectedUrl reads code and state from a pasted address", () => {
    expect(parseRedirectedUrl(" https://x.example/cb?code=1&state=2#frag ")).toEqual({
      code: "1",
      state: "2",
      error: undefined,
    });
  });

  test("an error answered with status 200 (GitHub) is an error; pending device polls are not", async () => {
    const provider = new FakeProvider();
    provider.answer("urn:ietf:params:oauth:grant-type:device_code", { error: "authorization_pending" });
    expect(await pollDeviceCode(provider.http, "https://t.example", { clientId: "c" }, "d")).toEqual({
      status: "pending",
      slowDown: false,
    });
    provider.answer("urn:ietf:params:oauth:grant-type:device_code", { error: "access_denied" });
    await expect(pollDeviceCode(provider.http, "https://t.example", { clientId: "c" }, "d")).rejects.toThrow(
      "access_denied",
    );
  });
});

describe("authorization-code sign-in", () => {
  test("a new connection needs a sign-in and cannot be resolved before", async () => {
    const ctx = await setup();
    const created = await ctx.service.create("outlook", microsoft, ACTOR);
    expect(created.status).toBe("needs_reauth");
    expect(created.oauth).toMatchObject({ grant: "authorizationCode", signedIn: false, missingScopes: [] });

    const err = await ctx.service.resolve("outlook", "workflow:mail").catch((e) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect(err.status).toBe(409);
    expect(err.signInRequired).toBe(true);
  });

  test("start builds the consent URL from the template; the callback stores the tokens", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", {
      access_token: "at-1",
      refresh_token: "rt-1",
      expires_in: 3600,
      id_token: idToken({ preferred_username: "ann@contoso.example" }),
      scope: "User.Read Mail.Read",
    });

    const { start, result } = await signInWithCode(ctx, "outlook");
    const auth = new URL(start.authUrl);
    expect(auth.origin + auth.pathname).toBe("https://login.microsoftonline.com/contoso.example/oauth2/v2.0/authorize");
    expect(auth.searchParams.get("scope")).toBe("User.Read Mail.Read offline_access openid email");
    expect(auth.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(start.redirectUri).toBe(REDIRECT);

    expect(result).toEqual({ status: "complete", name: "outlook", account: "ann@contoso.example", missingScopes: [] });
    const exchange = ctx.provider.requests.at(-1)!;
    expect(exchange.form.get("code")).toBe("the-code");
    expect(exchange.form.get("client_secret")).toBe("shh");
    expect(exchange.form.get("code_verifier")).toBeTruthy();

    // The refresh token is in the vault (hidden from secretsSet), the state in the row.
    expect(ctx.vault.listKeys("connection:outlook")).toContain(OAUTH_SECRET_KEYS.refreshToken);
    const info = ctx.service.get("outlook")!;
    expect(info.secretsSet).toEqual(["clientSecret"]);
    expect(info.status).toBe("ok");
    expect(info.oauth).toMatchObject({ signedIn: true, account: "ann@contoso.example", missingScopes: [] });

    // Resolving hands out the cached access token as bearer token.
    const resolved = await ctx.service.resolve("outlook", "workflow:mail");
    expect(resolved.oauth).toEqual({
      accessToken: "at-1",
      scopes: ["User.Read", "Mail.Read"],
      account: "ann@contoso.example",
    });
    expect(resolved.http).toEqual({
      baseUrl: "https://graph.microsoft.com/v1.0",
      headers: { Authorization: "Bearer at-1" },
      query: {},
    });
    expect(ctx.provider.count("refresh_token")).toBe(0);
  });

  test("a code is redeemed once, an unknown state is refused, a provider error is reported", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", { access_token: "at", refresh_token: "rt" });
    const { start, result } = await signInWithCode(ctx, "outlook");
    expect(result.status).toBe("complete");
    expect(await ctx.signIn.completeCode({ code: "again", state: start.state })).toEqual(result);
    expect(ctx.provider.count("authorization_code")).toBe(1);

    expect((await ctx.signIn.completeCode({ code: "x", state: "forged" })).status).toBe("error");

    const second = await ctx.signIn.start("outlook");
    if (second.kind !== "redirect") throw new Error("expected a redirect");
    expect(await ctx.signIn.completeCode({ state: second.state, error: "access_denied" })).toEqual({
      status: "error",
      error: "The provider reported: access_denied",
    });
  });

  test("a sign-in expires after its time limit", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    const start = await ctx.signIn.start("outlook");
    if (start.kind !== "redirect") throw new Error("expected a redirect");
    ctx.advance(16 * 60_000);
    expect((await ctx.signIn.completeCode({ code: "c", state: start.state })).status).toBe("error");
  });

  test("the pasted address finishes the sign-in like the callback", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", { access_token: "at", refresh_token: "rt" });
    const start = await ctx.signIn.start("outlook");
    if (start.kind !== "redirect") throw new Error("expected a redirect");
    const result = await ctx.signIn.completeFromUrl(`http://localhost/cb?code=c&state=${start.state}`);
    expect(result.status).toBe("complete");
  });

  test("a change of the client during the sign-in refuses the tokens", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", { access_token: "at", refresh_token: "rt" });
    const start = await ctx.signIn.start("outlook");
    if (start.kind !== "redirect") throw new Error("expected a redirect");
    await ctx.service.update("outlook", { ...microsoft, config: { ...microsoft.config, clientId: "app-2" } }, ACTOR);
    const result = await ctx.signIn.completeCode({ code: "c", state: start.state });
    expect(result.status).toBe("error");
    expect(ctx.vault.listKeys("connection:outlook")).not.toContain(OAUTH_SECRET_KEYS.refreshToken);
  });
});

describe("refresh", () => {
  async function signedIn() {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 });
    await signInWithCode(ctx, "outlook");
    return ctx;
  }

  test("an expired token is refreshed once for concurrent users, and a rotated refresh token is stored", async () => {
    const ctx = await signedIn();
    ctx.advance(3600 * 1000);
    ctx.provider.answer("refresh_token", { access_token: "at-2", refresh_token: "rt-2", expires_in: 3600 });
    let release: () => void = () => {};
    ctx.provider.gate = new Promise((resolve) => {
      release = resolve;
    });
    const both = Promise.all([
      ctx.service.resolve("outlook", "workflow:mail"),
      ctx.service.resolve("outlook", "workflow:mail"),
    ]);
    await Bun.sleep(5);
    release();
    const [a, b] = await both;
    ctx.provider.gate = null;

    expect(a.oauth?.accessToken).toBe("at-2");
    expect(b.oauth?.accessToken).toBe("at-2");
    expect(ctx.provider.count("refresh_token")).toBe(1);
    expect(ctx.provider.requests.at(-1)!.form.get("refresh_token")).toBe("rt-1");
    const stored = await ctx.vault.resolve("connection:outlook", OAUTH_SECRET_KEYS.refreshToken, "core:connections");
    expect(stored.value).toBe("rt-2");

    // Cached until shortly before expiry.
    await ctx.service.resolve("outlook", "workflow:mail");
    expect(ctx.provider.count("refresh_token")).toBe(1);
  });

  test("after a restart (no cache) the stored refresh token is used", async () => {
    const ctx = await signedIn();
    const restarted = new ConnectionService(ctx.db, () => ctx.vault, new ConnectionTypeRegistry(), {
      oauthHttp: ctx.provider.http,
    });
    ctx.provider.answer("refresh_token", { access_token: "at-3", expires_in: 3600 });
    expect((await restarted.resolve("outlook", "workflow:mail")).oauth?.accessToken).toBe("at-3");
  });

  test("a refused grant marks the connection needs_reauth", async () => {
    const ctx = await signedIn();
    ctx.advance(3600 * 1000);
    ctx.provider.answer("refresh_token", {
      status: 400,
      body: { error: "invalid_grant", error_description: "revoked" },
    });
    const err = await ctx.service.resolve("outlook", "workflow:mail").catch((e) => e);
    expect(err.status).toBe(409);
    expect(err.signInRequired).toBe(true);
    const info = ctx.service.get("outlook")!;
    expect(info.status).toBe("needs_reauth");
    expect(info.lastError).toContain("revoked");

    // The test reports it the same way.
    expect((await ctx.service.test("outlook")).ok).toBe(false);
    expect(ctx.service.get("outlook")!.status).toBe("needs_reauth");
  });

  test("an unreachable token endpoint is a 502 and keeps the sign-in", async () => {
    const ctx = await signedIn();
    ctx.advance(3600 * 1000);
    ctx.provider.answer("refresh_token", { status: 503, body: { message: "down" } });
    const err = await ctx.service.resolve("outlook", "workflow:mail").catch((e) => e);
    expect(err.status).toBe(502);
    expect(ctx.service.get("outlook")!.status).toBe("ok");
  });

  test("consumers are still checked", async () => {
    const ctx = await signedIn();
    const err = await ctx.service.resolve("outlook", "workflow:other").catch((e) => e);
    expect(err.status).toBe(403);
  });
});

describe("scopes", () => {
  test("a grant with fewer scopes is missing_scopes; extending asks for the old and new ones", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", { access_token: "at", refresh_token: "rt", scope: "User.Read" });
    const { result } = await signInWithCode(ctx, "outlook");
    expect(result).toMatchObject({ status: "complete", missingScopes: ["Mail.Read"] });
    expect(ctx.service.get("outlook")).toMatchObject({
      status: "missing_scopes",
      oauth: { grantedScopes: ["User.Read"], missingScopes: ["Mail.Read"] },
    });

    // Adding a scope keeps the tokens but reports it missing.
    ctx.provider.answer("authorization_code", {
      access_token: "at",
      refresh_token: "rt",
      scope: "https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read Files.Read",
    });
    await ctx.service.update(
      "outlook",
      { ...microsoft, config: { ...microsoft.config, scopes: "User.Read Mail.Read Files.Read" } },
      ACTOR,
    );
    expect(ctx.service.get("outlook")).toMatchObject({
      status: "missing_scopes",
      oauth: { signedIn: true, missingScopes: ["Mail.Read", "Files.Read"] },
    });

    const { start, result: extended } = await signInWithCode(ctx, "outlook", true);
    expect(new URL(start.authUrl).searchParams.get("scope")).toBe(
      "User.Read Mail.Read Files.Read offline_access openid email",
    );
    // Graph scopes compare without their https://graph.microsoft.com/ prefix.
    expect(extended).toMatchObject({ status: "complete", missingScopes: [] });
    expect(ctx.service.get("outlook")!.status).toBe("ok");
  });

  test("Google's email alias counts as granted", async () => {
    const ctx = await setup();
    await ctx.service.create(
      "drive",
      {
        type: "google",
        authMode: "authorizationCode",
        config: { clientId: "g", scopes: "email https://www.googleapis.com/auth/drive.readonly" },
        secrets: { clientSecret: "gs" },
        consumers: [],
      },
      ACTOR,
    );
    ctx.provider.answer("authorization_code", {
      access_token: "at",
      refresh_token: "rt",
      id_token: idToken({ email: "bob@example.com" }),
      scope: "https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/drive.readonly openid",
    });
    const { start, result } = await signInWithCode(ctx, "drive");
    const params = new URL(start.authUrl).searchParams;
    expect(params.get("access_type")).toBe("offline");
    expect(params.get("prompt")).toBe("consent");
    expect(result).toMatchObject({ account: "bob@example.com", missingScopes: [] });
  });
});

describe("changes and other grants", () => {
  test("changing the client or the sign-in method drops the tokens; the description does not", async () => {
    const ctx = await setup();
    await ctx.service.create("outlook", microsoft, ACTOR);
    ctx.provider.answer("authorization_code", { access_token: "at", refresh_token: "rt" });
    await signInWithCode(ctx, "outlook");

    // Secret fields left empty (as the page sends them) are no change.
    await ctx.service.update("outlook", { ...microsoft, secrets: {}, description: "Mail" }, ACTOR);
    expect(ctx.service.get("outlook")).toMatchObject({ status: "ok", oauth: { signedIn: true } });

    await ctx.service.update("outlook", { ...microsoft, config: { ...microsoft.config, tenant: "other" } }, ACTOR);
    expect(ctx.service.get("outlook")).toMatchObject({ status: "needs_reauth", oauth: { signedIn: false } });
    expect(ctx.vault.listKeys("connection:outlook")).toEqual(["clientSecret"]);
  });

  test("device sign-in polls the provider at its interval", async () => {
    const ctx = await setup();
    await ctx.service.create(
      "gh",
      { type: "github", authMode: "deviceCode", config: { clientId: "Iv1.x", scopes: "repo" }, consumers: [] },
      ACTOR,
    );
    ctx.provider.answer("https://github.com/login/device/code", {
      device_code: "dev",
      user_code: "ABCD-1234",
      verification_uri: "https://github.com/login/device",
      expires_in: 900,
      interval: 5,
    });
    ctx.provider.answer(
      "urn:ietf:params:oauth:grant-type:device_code",
      { error: "authorization_pending" },
      { access_token: "gho_x", scope: "repo", token_type: "bearer" },
    );

    const start = await ctx.signIn.start("gh");
    expect(start).toMatchObject({ kind: "device", userCode: "ABCD-1234", interval: 5 });
    if (start.kind !== "device") throw new Error("expected a device sign-in");

    expect(await ctx.signIn.status(start.state)).toEqual({ status: "pending" });
    expect(ctx.provider.count("urn:ietf:params:oauth:grant-type:device_code")).toBe(0);
    ctx.advance(5000);
    expect(await ctx.signIn.status(start.state)).toEqual({ status: "pending" });
    ctx.advance(5000);
    const done = await ctx.signIn.status(start.state);
    expect(done).toMatchObject({ status: "complete", name: "gh", missingScopes: [] });

    // GitHub issues no refresh token: the access token itself is stored and does not expire.
    expect(ctx.vault.listKeys("connection:gh")).toEqual([OAUTH_SECRET_KEYS.accessToken]);
    const restarted = new ConnectionService(ctx.db, () => ctx.vault, new ConnectionTypeRegistry(), {
      oauthHttp: ctx.provider.http,
    });
    await restarted.update(
      "gh",
      {
        type: "github",
        authMode: "deviceCode",
        config: { clientId: "Iv1.x", scopes: "repo" },
        consumers: ["workflow:*"],
      },
      ACTOR,
    );
    expect((await restarted.resolve("gh", "workflow:any")).http?.headers).toEqual({ Authorization: "Bearer gho_x" });
  });

  test("client credentials: no user sign-in, the token is fetched on use", async () => {
    const ctx = await setup();
    const created = await ctx.service.create(
      "graph-app",
      {
        type: "microsoft",
        authMode: "clientCredentials",
        config: { tenant: "t1", clientId: "app", scopes: "https://graph.microsoft.com/.default" },
        secrets: { clientSecret: "s" },
        consumers: ["workflow:*"],
      },
      ACTOR,
    );
    expect(created.status).toBe("untested");
    expect(created.oauth).toMatchObject({ grant: "clientCredentials", signedIn: true });

    ctx.provider.answer("client_credentials", { access_token: "app-at", expires_in: 3600 });
    const resolved = await ctx.service.resolve("graph-app", "workflow:x");
    expect(resolved.oauth?.accessToken).toBe("app-at");
    const request = ctx.provider.requests.at(-1)!;
    expect(request.url).toBe("https://login.microsoftonline.com/t1/oauth2/v2.0/token");
    expect(request.form.get("scope")).toBe("https://graph.microsoft.com/.default");

    expect(await ctx.service.test("graph-app")).toEqual({ ok: true, message: "Access token received" });
    expect(ctx.service.get("graph-app")!.status).toBe("ok");
    expect(ctx.provider.count("client_credentials")).toBe(1);

    const start = await ctx.signIn.start("graph-app");
    expect(start).toMatchObject({ kind: "complete", result: { status: "complete" } });
  });

  test("a custom provider allows its own (private) endpoint hosts", async () => {
    const ctx = await setup();
    await ctx.service.create(
      "idp",
      {
        type: "oauth2",
        authMode: "authorizationCode",
        config: {
          tokenUrl: "https://sso.lan/token",
          authUrl: "https://sso.lan/auth",
          clientId: "c",
          scopes: "api",
          baseUrl: "https://api.lan",
          allowPrivateNetwork: true,
        },
        consumers: [],
      },
      ACTOR,
    );
    ctx.provider.answer("authorization_code", { access_token: "at", refresh_token: "rt" });
    let allowHosts: readonly string[] = [];
    const original = ctx.provider.http;
    const signIn = new OAuthSignIn({
      service: ctx.service,
      http: (request) => {
        allowHosts = request.allowHosts;
        return original(request);
      },
      redirectUri: () => REDIRECT,
    });
    const start = await signIn.start("idp");
    if (start.kind !== "redirect") throw new Error("expected a redirect");
    expect(start.authUrl.startsWith("https://sso.lan/auth?")).toBe(true);
    expect((await signIn.completeCode({ code: "c", state: start.state })).status).toBe("complete");
    expect(allowHosts).toEqual(["sso.lan"]);
  });

  test("a non-OAuth connection cannot sign in", async () => {
    const ctx = await setup();
    await ctx.service.create(
      "plain",
      { type: "http", authMode: "none", config: { baseUrl: "https://x.example" }, consumers: [] },
      ACTOR,
    );
    const err = await ctx.signIn.start("plain").catch((e) => e);
    expect(err.status).toBe(400);
  });
});

describe("discovery", () => {
  /** A type whose sign-in discovers its endpoints and registers a client, like the MCP extension's. */
  function discoveringType(discover: (context: ConnectionOAuthDiscoverContext) => Promise<ConnectionOAuthDiscovery>) {
    const definition: ConnectionTypeDefinition = {
      label: "Discovering",
      capabilities: [],
      fields: Type.Object({ url: Type.String() }),
      authModes: {
        authorizationCode: {
          label: "Browser",
          oauth: {
            grant: "authorizationCode",
            settings: ({ config }) => ({
              tokenUrl: "",
              clientId: "",
              scopes: [],
              resource: String(config.url ?? ""),
            }),
            discover: (_settings, context) => discover(context),
          },
        },
      },
    };
    return new ConnectionTypeRegistry(() => [{ type: "discovering", definition, extensionName: "test" }]);
  }

  const write: ConnectionWrite = {
    type: "discovering",
    authMode: "authorizationCode",
    config: { url: "https://mcp.example/mcp" },
    consumers: ["ext:mcp"],
  };

  test("the discovered endpoints and client are used, stored, and reused for the next sign-in", async () => {
    const contexts: ConnectionOAuthDiscoverContext[] = [];
    const ctx = await setup(
      discoveringType(async (context) => {
        contexts.push(context);
        return {
          authUrl: "https://as.example/authorize",
          tokenUrl: "https://as.example/token",
          clientId: context.previous?.clientId ?? "registered-1",
          clientSecret: "reg-secret",
          resource: "https://mcp.example/mcp",
          extraScopes: ["tools"],
          registration: "note",
        };
      }),
    );
    await ctx.service.create("remote", write, ACTOR);

    ctx.provider.answer("authorization_code", { access_token: "at-1", refresh_token: "rt-1", expires_in: 60 });
    const { start, result } = await signInWithCode(ctx, "remote");
    expect(result).toMatchObject({ status: "complete", name: "remote" });
    expect(contexts[0]).toMatchObject({ redirectUri: REDIRECT });
    expect(contexts[0]!.previous).toBeUndefined();
    const consent = new URL(start.authUrl);
    expect(consent.origin + consent.pathname).toBe("https://as.example/authorize");
    expect(Object.fromEntries(consent.searchParams)).toMatchObject({
      client_id: "registered-1",
      scope: "tools",
      resource: "https://mcp.example/mcp",
    });
    const exchange = ctx.provider.requests.at(-1)!;
    expect(exchange.url).toBe("https://as.example/token");
    expect(Object.fromEntries(exchange.form)).toMatchObject({
      client_id: "registered-1",
      client_secret: "reg-secret",
      resource: "https://mcp.example/mcp",
    });
    // The registered client's secret is a token key: in the vault, but no secret field.
    const secret = await ctx.vault.resolve("connection:remote", OAUTH_SECRET_KEYS.clientSecret, "core:connections");
    expect(secret.value).toBe("reg-secret");
    expect(ctx.service.get("remote")?.secretsSet).toEqual([]);

    // A refresh uses the stored discovery.
    ctx.advance(3600 * 1000);
    ctx.provider.answer("refresh_token", { access_token: "at-2", expires_in: 3600 });
    const resolved = await ctx.service.resolve("remote", "ext:mcp");
    expect(resolved.oauth?.accessToken).toBe("at-2");
    expect(Object.fromEntries(ctx.provider.requests.at(-1)!.form)).toMatchObject({
      grant_type: "refresh_token",
      client_id: "registered-1",
      client_secret: "reg-secret",
      resource: "https://mcp.example/mcp",
    });

    // The next sign-in gets the previous discovery, with its client secret.
    await signInWithCode(ctx, "remote");
    expect(contexts[1]!.previous).toMatchObject({ clientId: "registered-1", clientSecret: "reg-secret" });
  });

  test("a failing discovery is a 502; a changed resource drops the sign-in and its discovery", async () => {
    let fail = true;
    const ctx = await setup(
      discoveringType(async () => {
        if (fail) throw new Error("no metadata");
        return { authUrl: "https://as.example/authorize", tokenUrl: "https://as.example/token", clientId: "c" };
      }),
    );
    await ctx.service.create("remote", write, ACTOR);
    const err = await ctx.signIn.start("remote").catch((e) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect(err.status).toBe(502);
    expect(err.message).toContain("no metadata");

    fail = false;
    ctx.provider.answer("authorization_code", { access_token: "at-1", refresh_token: "rt-1" });
    await signInWithCode(ctx, "remote");
    expect(ctx.service.get("remote")?.status).toBe("ok");

    // Another server URL is another resource: the tokens no longer fit.
    const changed = await ctx.service.update("remote", { ...write, config: { url: "https://mcp.example/b" } }, ACTOR);
    expect(changed.status).toBe("needs_reauth");
    expect(ctx.vault.listKeys("connection:remote")).toEqual([]);
    const refused = await ctx.service.resolve("remote", "ext:mcp").catch((e) => e);
    expect(refused).toBeInstanceOf(ConnectionError);
    expect(refused.signInRequired).toBe(true);
  });
});

describe("client metadata document", () => {
  const URL_ = "https://palim.example/base/api/connection-oauth/client-metadata.json";

  test("is offered only with an https public URL", () => {
    expect(oauthClientMetadataUrl("https://palim.example/base/")).toBe(URL_);
    expect(oauthClientMetadataUrl("http://palim.example")).toBeUndefined();
    expect(oauthClientMetadataUrl("")).toBeUndefined();
    expect(oauthClientMetadataDocument("http://palim.example")).toBeUndefined();
  });

  test("names its own URL as client ID and the callback as redirect URI", () => {
    expect(oauthClientMetadataDocument("https://palim.example/base")).toEqual({
      client_id: URL_,
      client_name: "Palim",
      redirect_uris: ["https://palim.example/base/api/connection-oauth/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  test("is served by the sign-in routes, or 404 without an https public URL", async () => {
    const request = () => new Request("http://localhost/api/connection-oauth/client-metadata.json");
    const served = await connectionOAuthRoutes(
      () => undefined,
      () => "https://palim.example",
      () => "https://palim.example",
    ).handle(request());
    expect(served.status).toBe(200);
    expect(served.headers.get("cache-control")).toContain("max-age=");
    expect(((await served.json()) as { client_id: string }).client_id).toBe(
      "https://palim.example/api/connection-oauth/client-metadata.json",
    );

    const missing = await connectionOAuthRoutes(
      () => undefined,
      () => "http://localhost:3000",
      () => "",
    ).handle(request());
    expect(missing.status).toBe(404);
  });

  test("its URL is handed to the discovery of a sign-in", async () => {
    const contexts: ConnectionOAuthDiscoverContext[] = [];
    const types = new ConnectionTypeRegistry(() => [
      {
        type: "discovering",
        extensionName: "test",
        definition: {
          label: "Discovering",
          capabilities: [],
          fields: Type.Object({}),
          authModes: {
            authorizationCode: {
              label: "Browser",
              oauth: {
                grant: "authorizationCode",
                settings: () => ({ tokenUrl: "", clientId: "", scopes: [] }),
                discover: async (_settings, context) => {
                  contexts.push(context);
                  return {
                    authUrl: "https://as.example/authorize",
                    tokenUrl: "https://as.example/token",
                    clientId: URL_,
                  };
                },
              },
            },
          },
        },
      },
    ]);
    const ctx = await setup(types, { clientMetadataUrl: URL_ });
    await ctx.service.create(
      "remote",
      { type: "discovering", authMode: "authorizationCode", config: {}, consumers: [] },
      ACTOR,
    );
    const start = await ctx.signIn.start("remote");
    expect(contexts[0]?.clientMetadataUrl).toBe(URL_);
    expect(start.kind === "redirect" && new URL(start.authUrl).searchParams.get("client_id")).toBe(URL_);
  });
});

describe("callbackTarget", () => {
  test("sends the browser to the connections page with the result", () => {
    expect(callbackTarget("https://palim.example", { status: "complete", name: "outlook", missingScopes: [] })).toBe(
      "https://palim.example/?signIn=ok&connection=outlook#/connections",
    );
    expect(callbackTarget("https://p.example", { status: "error", error: "nope & more" })).toBe(
      "https://p.example/?signIn=error&message=nope+%26+more#/connections",
    );
  });
});
