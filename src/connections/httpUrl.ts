/**
 * Joins request paths to the base URL of an HTTP connection.
 *
 * Free of path aliases: the extension SDK exports it.
 *
 * @module
 */

/**
 * Builds the URL of a request with a connection: the path joined to the base
 * URL, plus the auth query parameters. The access data belongs to the base
 * URL's origin, so a path that leads elsewhere (an absolute URL such as
 * `https://other.example/`) is refused.
 *
 * @param baseUrl - The connection's base URL (e.g. `https://api.example.com/v1`)
 * @param path - Path relative to the base URL (empty for the base URL itself); may carry a query string
 * @param query - Auth query parameters to add
 * @returns The full URL
 * @throws If the base URL is invalid or the path leads to another origin
 */
export function connectionUrl(baseUrl: string, path: string, query: Record<string, string> = {}): URL {
  const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  const url = new URL(path.replace(/^\/+/, ""), base);
  if (url.origin !== base.origin) {
    throw new Error(`"${path}" leads away from the connection's base URL; give a path relative to ${base.href}`);
  }
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url;
}
