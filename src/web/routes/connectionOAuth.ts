/**
 * OAuth2 sign-in routes of connections.
 *
 * Starting and finishing a sign-in by hand needs `secrets:write` (see
 * `authorize.ts`), because it stores tokens in the vault. Reading the status of
 * a started sign-in needs only a login: the random `state` nonce names it.
 * The callback is public: the provider sends the browser there without a
 * token, and only the single-use `state` nonce authorizes it.
 *
 * Handles:
 * - `GET /api/connection-oauth/config` - The redirect URI to register with providers
 * - `POST /api/connection-oauth/start` - Start the sign-in of a connection (`extend` asks again for granted scopes)
 * - `GET /api/connection-oauth/status?state=` - Status of a started sign-in (polls a device sign-in)
 * - `POST /api/connection-oauth/complete` - Finish with the address the provider redirected to (pasted)
 * - `GET /api/connection-oauth/callback` - Public provider redirect; finishes and sends the browser to the Connections page
 * - `GET /api/connection-oauth/client-metadata.json` - Public client metadata document (Palim's client ID at
 *   authorization servers that support Client ID Metadata Documents); 404 without an `https` `WEB_PUBLIC_URL`
 */

import { OAUTH_CALLBACK_PATH, OAUTH_CLIENT_METADATA_PATH } from "@shared/connections";
import { Type } from "@sinclair/typebox";
import { oauthClientMetadataDocument } from "@src/connections/oauth/clientMetadata";
import type { OAuthSignIn, SignInStatus } from "@src/connections/oauth/signIn";
import { ConnectionError } from "@src/connections/service";
import { Elysia } from "elysia";

/** Body of `POST /api/connection-oauth/start`. */
const StartBody = Type.Object({
  name: Type.String({ minLength: 1, description: "Connection name" }),
  extend: Type.Optional(Type.Boolean({ description: "Also ask again for the scopes granted before" })),
});

/** Body of `POST /api/connection-oauth/complete`. */
const CompleteBody = Type.Object({
  redirectedUrl: Type.String({ minLength: 1, description: "The full address the provider sent the browser to" }),
});

/** Query of `GET /api/connection-oauth/status`. */
const StatusQuery = Type.Object({ state: Type.String({ minLength: 1, description: "The sign-in's nonce" }) });

/** How long authorization servers may cache the client metadata document. */
const CLIENT_METADATA_MAX_AGE_S = 3600;

/** Query of the provider redirect. */
const CallbackQuery = Type.Object({
  code: Type.Optional(Type.String()),
  state: Type.Optional(Type.String()),
  error: Type.Optional(Type.String()),
});

/**
 * Where the callback sends the browser: the Connections page, with the result
 * in the query (before the hash, as the UI routes by hash) so the page shows it.
 *
 * @param baseUrl - Public base URL of the operator UI
 * @param result - The sign-in result
 * @returns The address
 */
export function callbackTarget(baseUrl: string, result: SignInStatus): string {
  const query = new URLSearchParams();
  if (result.status === "complete") {
    query.set("signIn", result.missingScopes.length > 0 ? "missing_scopes" : "ok");
    query.set("connection", result.name);
  } else {
    query.set("signIn", "error");
    query.set("message", result.status === "error" ? result.error : "pending");
  }
  return `${baseUrl}/?${query.toString()}#/connections`;
}

/**
 * Creates the OAuth2 sign-in route group.
 *
 * @param getSignIn - Getter for the sign-in service (undefined before boot wires it)
 * @param baseUrl - Returns the public base URL of the operator UI
 * @param publicUrl - Returns the configured `WEB_PUBLIC_URL` (empty when unset), the base of the client metadata document
 * @returns Elysia plugin with the sign-in routes
 */
export function connectionOAuthRoutes(
  getSignIn: () => OAuthSignIn | undefined,
  baseUrl: () => string,
  publicUrl: () => string,
) {
  /**
   * Runs a handler with the service, answering 503 without one and mapping a
   * {@link ConnectionError} to its status.
   *
   * @param handler - The work to do
   * @returns The handler's result, or an error response
   */
  async function withSignIn<T>(handler: (signIn: OAuthSignIn) => T | Promise<T>): Promise<T | Response> {
    const signIn = getSignIn();
    if (!signIn) return Response.json({ error: "Connections not available" }, { status: 503 });
    try {
      return await handler(signIn);
    } catch (err) {
      if (err instanceof ConnectionError) return Response.json({ error: err.message }, { status: err.status });
      throw err;
    }
  }

  return new Elysia()
    .get("/api/connection-oauth/config", () => withSignIn((signIn) => ({ redirectUri: signIn.redirectUri() })))
    .post(
      "/api/connection-oauth/start",
      ({ body }) => withSignIn((signIn) => signIn.start(body.name, { extend: body.extend === true })),
      { body: StartBody },
    )
    .get("/api/connection-oauth/status", ({ query }) => withSignIn((signIn) => signIn.status(query.state)), {
      query: StatusQuery,
    })
    .post(
      "/api/connection-oauth/complete",
      ({ body }) => withSignIn((signIn) => signIn.completeFromUrl(body.redirectedUrl)),
      { body: CompleteBody },
    )
    .get(
      OAUTH_CALLBACK_PATH,
      ({ query }) =>
        withSignIn(async (signIn) => {
          const result = await signIn.completeCode(query);
          return new Response(null, {
            status: 302,
            headers: { location: callbackTarget(baseUrl(), result), "referrer-policy": "no-referrer" },
          });
        }),
      { query: CallbackQuery },
    )
    .get(OAUTH_CLIENT_METADATA_PATH, () => {
      const document = oauthClientMetadataDocument(publicUrl());
      if (!document) return Response.json({ error: "Not found" }, { status: 404 });
      return Response.json(document, {
        headers: { "cache-control": `public, max-age=${CLIENT_METADATA_MAX_AGE_S}` },
      });
    });
}
