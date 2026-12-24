/**
 * CORS headers for all origins, without losing the browser cache.
 *
 * @module
 */

import { cors } from "@elysia/cors";
import { Elysia } from "elysia";

/**
 * Creates the CORS plugin. Any origin may call the API; it authenticates with
 * bearer tokens, never cookies.
 *
 * @returns An Elysia plugin
 */
export function corsHeaders() {
  return (
    new Elysia({ name: "cors-headers" })
      .use(cors({ origin: true }))
      // The plugin sends `Vary: *`, which forbids browsers to reuse any cached response, also of
      // immutable assets. Only the request's Origin changes the answer.
      .onRequest(({ set }) => {
        set.headers.vary = "Origin";
      })
      .as("global")
  );
}
