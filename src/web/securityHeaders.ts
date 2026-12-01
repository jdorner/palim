/**
 * Security headers for every HTTP response: a Content Security Policy that
 * forbids inline and foreign scripts and framing, plus HSTS on HTTPS.
 *
 * The session token lives in localStorage, so any script running on this
 * origin can take over the account. The CSP is defense in depth against a
 * future XSS sink: injected markup can neither run inline script nor load
 * script from elsewhere, and images can't carry data to other hosts.
 *
 * @module
 */

import { Elysia } from "elysia";
import { isHttpsRequest } from "./auth";

/**
 * The policy for the operator UI, the portal and extension UI bundles.
 *
 * - `style-src 'unsafe-inline'`: Svelte `style:` directives, Rangi's token
 *   colors and Mermaid's SVG `<style>` are all inline.
 * - `img-src` has no remote hosts, so a markdown image can't send data out.
 *   Uploaded previews use `blob:`, and icons may use `data:`.
 * - `connect-src 'self'` covers the same-origin WebSocket (`ws:`/`wss:`).
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join("; ");

/** HSTS: one year, this host only (Palim may share a parent domain with plain-HTTP hosts). */
export const STRICT_TRANSPORT_SECURITY = "max-age=31536000";

/**
 * Elysia plugin that adds the security headers to every response.
 *
 * The headers are set on the request context before routing, so Elysia merges
 * them into whatever a handler returns, static files and errors included. A
 * route that returns a `Response` with its own `Content-Security-Policy`
 * (an extension page that needs a different policy) keeps it.
 *
 * @returns Elysia plugin, applied globally
 */
export function securityHeaders() {
  return new Elysia({ name: "security-headers" })
    .onRequest(({ request, server, set }) => {
      set.headers["content-security-policy"] = CONTENT_SECURITY_POLICY;
      set.headers["x-frame-options"] = "DENY";
      set.headers["x-content-type-options"] = "nosniff";
      set.headers["referrer-policy"] = "same-origin";
      if (isHttpsRequest(request, server)) set.headers["strict-transport-security"] = STRICT_TRANSPORT_SECURITY;
    })
    .as("global");
}
