/**
 * Request limits shared by the `web`/`curl` script and the host-side
 * connection route.
 *
 * @module
 */

/** Maximum redirects to follow. */
export const MAX_REDIRECTS = 10;

/** Request timeout in milliseconds. */
export const TIMEOUT_MS = 15_000;

/** Cap on the downloaded response body, in bytes. */
export const MAX_BYTES = 5 * 1024 * 1024;

/** User-Agent header to reduce bot-blocking. */
export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";
