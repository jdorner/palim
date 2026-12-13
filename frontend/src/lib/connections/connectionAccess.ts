/**
 * Granting access to a connection: adds consumer patterns to it on the
 * server, which keeps its settings, secrets and sign-in as they are.
 *
 * @module
 */

import type { ConnectionInfo } from "$shared/connections";
import { responseError } from "../utils";

/** Fetch function the requests go through (`authFetch` in the app). */
export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Allows more consumers to use a connection. Patterns it already grants are
 * skipped by the server.
 *
 * @param fetcher - Authenticated fetch
 * @param name - Connection name
 * @param patterns - Consumer patterns to allow, e.g. `["workflow:daily"]`
 * @returns The connection with its new consumers
 * @throws {Error} With the server's message when the request fails
 */
export async function allowConnectionConsumers(
  fetcher: Fetcher,
  name: string,
  patterns: readonly string[],
): Promise<ConnectionInfo> {
  const res = await fetcher(`/api/connections/${encodeURIComponent(name)}/consumers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ patterns }),
  });
  if (!res.ok) throw new Error(await responseError(res));
  return (await res.json()) as ConnectionInfo;
}
