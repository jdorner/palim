/**
 * OAuth2 sign-in of connections, started from the connections page.
 *
 * - **Authorization code with PKCE:** the browser opens the provider's consent
 *   page, which sends it back to the public callback route
 *   ({@link OAUTH_CALLBACK_PATH}). When that redirect cannot reach Palim (the
 *   provider only allows another address, or Palim runs elsewhere), the user
 *   pastes the address from the browser instead ({@link OAuthSignIn.completeFromUrl}).
 * - **Device authorization:** the user enters a short code at the provider's
 *   page on any device; the page polls {@link OAuthSignIn.status}, which polls
 *   the provider at most once per interval it asked for.
 * - **Client credentials:** no user; the start fetches a token right away.
 *
 * Started sign-ins live in memory under a random `state` nonce (128 bits),
 * expire after {@link FLOW_TTL_MS}, and a code can be redeemed once. The nonce
 * is the only thing that authorizes the public callback.
 *
 * @module
 */

import { ConnectionError, type ConnectionService, type OAuthSignInTarget } from "../service";
import type { ConnectionOAuthDiscovery } from "../types";
import {
  buildAuthUrl,
  clientCredentialsToken,
  createPkce,
  type DeviceCodeGrant,
  exchangeCode,
  OAuthError,
  type OAuthHttp,
  parseRedirectedUrl,
  pollDeviceCode,
  startDeviceCode,
  type TokenSet,
} from "./protocol";
import { requestedScopes, withDiscovery } from "./tokens";

/** How long a started sign-in may take. */
export const FLOW_TTL_MS = 15 * 60_000;

/** Time limit of the discovery at the start of a sign-in (metadata and client registration). */
const DISCOVERY_TIMEOUT_MS = 30_000;

/** Status of a sign-in, as reported to the page. */
export type SignInStatus =
  | { status: "pending" }
  | { status: "complete"; name: string; account?: string; missingScopes: string[] }
  | { status: "error"; error: string };

/** What starting a sign-in returns to the page. */
export type SignInStart =
  | { kind: "redirect"; state: string; authUrl: string; redirectUri: string }
  | { kind: "device"; state: string; userCode: string; verificationUri: string; expiresIn: number; interval: number }
  | { kind: "complete"; result: SignInStatus };

/** A started sign-in. */
interface PendingSignIn {
  /** The connection and its settings at the start (with the discovered settings laid over them). */
  target: OAuthSignInTarget;
  /** The settings discovered at the start, stored with the tokens. */
  discovery?: ConnectionOAuthDiscovery;
  /** Epoch ms when the sign-in expires. */
  expiresAt: number;
  /** Authorization-code data. */
  code?: { redirectUri: string; verifier: string; used: boolean };
  /** Device-authorization data. */
  device?: DeviceCodeGrant & { nextPollAt: number };
  /** The final result, kept until expiry so the page can read it. */
  result?: SignInStatus;
}

/** Dependencies of {@link OAuthSignIn}. */
export interface OAuthSignInDeps {
  /** The connection service. */
  service: ConnectionService;
  /** HTTP client for the OAuth2 endpoints. */
  http: OAuthHttp;
  /** The redirect URI: the public base URL plus `OAUTH_CALLBACK_PATH`. */
  redirectUri: () => string;
  /** URL of the client metadata document, when Palim offers one (see `clientMetadata.ts`). */
  clientMetadataUrl?: () => string | undefined;
  /** Clock (injectable for tests). */
  now?: () => number;
}

/**
 * The message of an error, for the page.
 *
 * @param err - The error
 * @returns The message
 */
function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Runs and tracks the OAuth2 sign-ins of connections; see the module comment. */
export class OAuthSignIn {
  private readonly deps: OAuthSignInDeps;
  private readonly now: () => number;
  private readonly flows = new Map<string, PendingSignIn>();

  /**
   * @param deps - Connection service, HTTP client, redirect URI, clock
   */
  constructor(deps: OAuthSignInDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /**
   * The redirect URI to register with the provider.
   *
   * @returns The callback URL
   */
  redirectUri(): string {
    return this.deps.redirectUri();
  }

  /**
   * Starts the sign-in of a connection with its sign-in method's grant.
   *
   * @param name - Connection name
   * @param options - `extend`: also ask again for the scopes granted before (extending the permission)
   * @returns What the page shows next: a consent URL, a device code, or the result
   * @throws {ConnectionError} 400 when the connection does not sign in with OAuth2 or lacks an endpoint or client secret, 502 when the provider fails, else as {@link ConnectionService.oauthSignInTarget}
   */
  async start(name: string, options: { extend?: boolean } = {}): Promise<SignInStart> {
    let target = await this.deps.service.oauthSignInTarget(name);
    try {
      let discovery: ConnectionOAuthDiscovery | undefined;
      if (target.discover && target.grant === "authorizationCode") {
        try {
          const clientMetadataUrl = this.deps.clientMetadataUrl?.();
          discovery = await target.discover({
            redirectUri: this.deps.redirectUri(),
            ...(clientMetadataUrl ? { clientMetadataUrl } : {}),
            previous: target.discovered,
            signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
          });
        } catch (err) {
          // Metadata and client registration are the provider's side.
          throw new ConnectionError(502, `Discovery for connection "${name}" failed: ${messageOf(err)}`);
        }
        target = { ...target, settings: withDiscovery(target.ownSettings, discovery, discovery.clientSecret) };
      }
      const { settings } = target;
      const client = { clientId: settings.clientId, clientSecret: settings.clientSecret };
      const allowHosts = settings.allowHosts ?? [];
      const scopes = requestedScopes(settings, options.extend ? target.grantedScopes : []);
      if (!settings.clientId) throw new ConnectionError(400, `Connection "${name}" has no client ID`);
      switch (target.grant) {
        case "authorizationCode": {
          if (!settings.authUrl) throw new ConnectionError(400, `Connection "${name}" has no authorization endpoint`);
          const redirectUri = this.deps.redirectUri();
          const { verifier, challenge } = await createPkce();
          const state = this.register({
            target,
            ...(discovery ? { discovery } : {}),
            expiresAt: this.now() + FLOW_TTL_MS,
            code: { redirectUri, verifier, used: false },
          });
          const authUrl = buildAuthUrl({
            authUrl: settings.authUrl,
            clientId: settings.clientId,
            redirectUri,
            scopes,
            state,
            challenge,
            resource: settings.resource,
            params: settings.authParams,
          });
          return { kind: "redirect", state, authUrl, redirectUri };
        }
        case "deviceCode": {
          if (!settings.deviceCodeUrl) {
            throw new ConnectionError(400, `Connection "${name}" has no device authorization endpoint`);
          }
          const grant = await startDeviceCode(
            this.deps.http,
            settings.deviceCodeUrl,
            client,
            scopes,
            allowHosts,
            settings.resource,
          );
          const state = this.register({
            target,
            expiresAt: this.now() + Math.min(grant.expiresIn * 1000, FLOW_TTL_MS),
            device: { ...grant, nextPollAt: this.now() + grant.interval * 1000 },
          });
          return {
            kind: "device",
            state,
            userCode: grant.userCode,
            verificationUri: grant.verificationUri,
            expiresIn: grant.expiresIn,
            interval: grant.interval,
          };
        }
        case "clientCredentials": {
          if (!settings.clientSecret) throw new ConnectionError(400, `Connection "${name}" has no client secret`);
          const tokens = await clientCredentialsToken(
            this.deps.http,
            settings.tokenUrl,
            client,
            requestedScopes(settings),
            allowHosts,
            settings.resource,
          );
          return { kind: "complete", result: await this.finish(target, tokens) };
        }
      }
    } catch (err) {
      if (err instanceof OAuthError) throw new ConnectionError(502, err.message);
      throw err;
    }
  }

  /**
   * Finishes an authorization-code sign-in with the callback's parameters.
   * A code is redeemed once; asking again returns the stored result.
   *
   * @param params - `code`, `state` and `error` of the redirect
   * @returns The result (also kept for {@link status})
   */
  async completeCode(params: { code?: string; state?: string; error?: string }): Promise<SignInStatus> {
    this.prune();
    const flow = params.state ? this.flows.get(params.state) : undefined;
    if (!flow?.code) {
      return {
        status: "error",
        error: "This sign-in is unknown or has expired. Start it again on the Connections page.",
      };
    }
    if (flow.code.used) return flow.result ?? { status: "pending" };
    flow.code.used = true;
    if (params.error || !params.code) {
      flow.result = { status: "error", error: `The provider reported: ${params.error ?? "no authorization code"}` };
      return flow.result;
    }
    const { settings } = flow.target;
    try {
      const tokens = await exchangeCode(
        this.deps.http,
        settings.tokenUrl,
        { clientId: settings.clientId, clientSecret: settings.clientSecret },
        params.code,
        flow.code.redirectUri,
        flow.code.verifier,
        settings.allowHosts ?? [],
        settings.resource,
      );
      flow.result = await this.finish(flow.target, tokens, flow.discovery);
    } catch (err) {
      flow.result = { status: "error", error: messageOf(err) };
    }
    return flow.result;
  }

  /**
   * Finishes an authorization-code sign-in with the address the provider sent
   * the browser to, pasted by the user.
   *
   * @param redirectedUrl - The full address from the browser
   * @returns The result
   */
  async completeFromUrl(redirectedUrl: string): Promise<SignInStatus> {
    return this.completeCode(parseRedirectedUrl(redirectedUrl));
  }

  /**
   * Reports a sign-in's status. For a device sign-in this polls the provider,
   * at most once per interval it asked for.
   *
   * @param state - The sign-in's nonce
   * @returns The status
   */
  async status(state: string): Promise<SignInStatus> {
    this.prune();
    const flow = this.flows.get(state);
    if (!flow) return { status: "error", error: "The sign-in has expired. Start it again." };
    if (flow.result) return flow.result;
    if (!flow.device || this.now() < flow.device.nextPollAt) return { status: "pending" };

    const device = flow.device;
    device.nextPollAt = Number.POSITIVE_INFINITY; // no overlapping polls
    const { settings } = flow.target;
    try {
      const poll = await pollDeviceCode(
        this.deps.http,
        settings.tokenUrl,
        { clientId: settings.clientId, clientSecret: settings.clientSecret },
        device.deviceCode,
        settings.allowHosts ?? [],
        settings.resource,
      );
      if (poll.status === "pending") {
        if (poll.slowDown) device.interval += 5;
        device.nextPollAt = this.now() + device.interval * 1000;
        return { status: "pending" };
      }
      flow.result = await this.finish(flow.target, poll.tokens);
    } catch (err) {
      flow.result = { status: "error", error: messageOf(err) };
    }
    return flow.result;
  }

  /**
   * Stores the tokens of a successful sign-in with the connection.
   *
   * @param target - The connection as it was at the start
   * @param tokens - The tokens
   * @param discovery - The settings discovered at the start, if any
   * @returns The `complete` status
   * @throws {ConnectionError} When the connection changed or was deleted meanwhile
   */
  private async finish(
    target: OAuthSignInTarget,
    tokens: TokenSet,
    discovery?: ConnectionOAuthDiscovery,
  ): Promise<SignInStatus> {
    const done = await this.deps.service.completeOAuthSignIn(target.name, target.settingsKey, tokens, discovery);
    return { status: "complete", name: target.name, ...done };
  }

  /**
   * Registers a sign-in under a new nonce.
   *
   * @param flow - The sign-in
   * @returns The nonce
   */
  private register(flow: PendingSignIn): string {
    this.prune();
    const state = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64url");
    this.flows.set(state, flow);
    return state;
  }

  /** Drops expired sign-ins. */
  private prune(): void {
    const now = this.now();
    for (const [state, flow] of this.flows) {
      if (flow.expiresAt <= now) this.flows.delete(state);
    }
  }
}
