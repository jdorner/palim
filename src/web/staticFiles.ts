/**
 * Serves a built single-page app (operator UI, portal) with cache headers that
 * make browsers pick up a new build at once.
 *
 * @module
 */

import path from "node:path";
import { staticPlugin } from "@elysiajs/static";
import { mainLogger as log } from "@src/utils/logger";
import { Elysia } from "elysia";

/** Vite puts a content hash into these file names, so a changed file has a new URL. */
const HASHED_ASSETS = "/assets/";

/** Files with a fixed name that rarely change and only affect the look. */
const ICONS_AND_FONTS = /\.(png|svg|ico|woff2?)$/;

/**
 * The `Cache-Control` value for a file of a built app.
 *
 * @param file - Path of the file below the app's root, with a leading slash
 * @returns The header value
 */
export function staticCacheControl(file: string): string {
  if (file.startsWith(HASHED_ASSETS)) return "public, max-age=31536000, immutable";
  if (ICONS_AND_FONTS.test(file)) return "public, max-age=86400";
  // index.html names the current assets: a cached copy would keep an old build running against a newer API.
  return "no-cache";
}

/**
 * Creates the plugin that serves a built app.
 *
 * @param dir - The build output directory
 * @param prefix - URL path the app is served at, without a trailing slash ("" for the root)
 * @returns An Elysia plugin; one without routes when the app is not built, so the API still starts
 */
export async function staticFiles(dir: string, prefix = ""): Promise<Elysia> {
  if (!(await Bun.file(path.join(dir, "index.html")).exists())) {
    log.warn(`No built app in ${dir}: nothing is served at ${prefix || "/"}`);
    return new Elysia({ name: "static-files", seed: prefix });
  }
  return (
    new Elysia({ name: "static-files", seed: prefix })
      // Runs for files that exist only: a missing one throws and must not be cached.
      .onAfterHandle(({ request, set }) => {
        set.headers["cache-control"] = staticCacheControl(new URL(request.url).pathname.slice(prefix.length));
      })
      // The plugin remembers ETags for hours. After a rebuild it would answer 304 for changed files.
      .use(await staticPlugin({ assets: dir, prefix: prefix || "/", etag: false })) as unknown as Elysia
  );
}
