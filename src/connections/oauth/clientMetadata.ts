/**
 * Palim's OAuth client metadata document (Client ID Metadata Documents,
 * draft-ietf-oauth-client-id-metadata-document): a public JSON document whose
 * URL is the client ID. An authorization server that supports such documents
 * fetches it during the sign-in instead of requiring a client registration.
 *
 * The document is offered only when `WEB_PUBLIC_URL` is an `https` address:
 * the client ID must be an `https` URL, and the authorization server must be
 * able to fetch it.
 *
 * @module
 */

import { OAUTH_CALLBACK_PATH, OAUTH_CLIENT_METADATA_PATH } from "../../../shared/connections";

/** Name Palim presents itself with at authorization servers. */
export const OAUTH_CLIENT_NAME = "Palim";

/** The client metadata document (RFC 7591 client metadata plus `client_id`). */
export interface OAuthClientMetadataDocument {
  /** The document's own URL. */
  client_id: string;
  /** Name shown on consent pages. */
  client_name: string;
  /** The redirect URI of connection sign-ins. */
  redirect_uris: string[];
  /** Grants Palim uses. */
  grant_types: string[];
  /** Response types Palim uses. */
  response_types: string[];
  /** Palim is a public client (PKCE, no secret). */
  token_endpoint_auth_method: string;
}

/**
 * The URL of the client metadata document, Palim's client ID at authorization
 * servers that support such documents.
 *
 * @param publicUrl - The configured `WEB_PUBLIC_URL` (empty when unset)
 * @returns The URL, or undefined when the public URL is unset or not `https`
 */
export function oauthClientMetadataUrl(publicUrl: string): string | undefined {
  const base = publicUrl.replace(/\/+$/, "");
  if (!base.startsWith("https://")) return undefined;
  return `${base}${OAUTH_CLIENT_METADATA_PATH}`;
}

/**
 * The client metadata document served at {@link oauthClientMetadataUrl}.
 *
 * @param publicUrl - The configured `WEB_PUBLIC_URL` (empty when unset)
 * @returns The document, or undefined when the public URL is unset or not `https`
 */
export function oauthClientMetadataDocument(publicUrl: string): OAuthClientMetadataDocument | undefined {
  const clientId = oauthClientMetadataUrl(publicUrl);
  if (!clientId) return undefined;
  return {
    client_id: clientId,
    client_name: OAUTH_CLIENT_NAME,
    redirect_uris: [`${publicUrl.replace(/\/+$/, "")}${OAUTH_CALLBACK_PATH}`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}
