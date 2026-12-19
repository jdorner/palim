/**
 * Request limit for public routes that authenticate callers themselves: only
 * refused requests count, so a caller with valid credentials is never limited
 * while guessing credentials stays slow.
 *
 * State is in-memory (resets on restart) and bounded.
 *
 * @module
 */

/** Tunables for {@link FailureLimiter}. */
export interface FailureLimiterOptions {
  /** Refused requests allowed per client and window. */
  max: number;
  /** Length of the window in milliseconds (default one minute), starting at a client's first refused request. */
  windowMs?: number;
  /** Maximum number of tracked clients before the oldest are dropped. */
  maxEntries?: number;
  /** Clock override for tests. */
  now?: () => number;
}

/** Counts refused requests per client in fixed windows. */
export class FailureLimiter {
  /** Open windows by client, oldest first (all windows have the same length). */
  private readonly windows = new Map<string, { failures: number; endsAt: number }>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  /**
   * Creates a FailureLimiter.
   *
   * @param opts - The limit and optional tunables
   */
  constructor(opts: FailureLimiterOptions) {
    this.max = opts.max;
    this.windowMs = opts.windowMs ?? 60_000;
    this.maxEntries = opts.maxEntries ?? 10_000;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Runs a route's check of its caller under the limit. A client over the
   * limit gets a `429` even when the check passes; otherwise it could keep
   * guessing until one attempt succeeds. The limit is therefore tested again
   * after the check, which also covers requests sent in parallel.
   *
   * @param client - The client address
   * @param check - Returns what the route needs when the caller may proceed, or the refusal
   * @returns The check's result, or a `429` response
   */
  async guard<T>(client: string, check: () => Promise<T | Response> | T | Response): Promise<T | Response> {
    const blocked = this.blocked(client);
    if (blocked) return blocked;
    const result = await check();
    const blockedMeanwhile = this.blocked(client);
    if (blockedMeanwhile) return blockedMeanwhile;
    if (result instanceof Response) this.recordFailure(client);
    return result;
  }

  /** The `429` response for a client over the limit, otherwise null. */
  private blocked(client: string): Response | null {
    const window = this.windows.get(client);
    const remainingMs = window ? window.endsAt - this.now() : 0;
    if (!window || remainingMs <= 0 || window.failures < this.max) return null;
    return Response.json(
      { error: "Too many refused requests" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(remainingMs / 1000)) } },
    );
  }

  /** Counts a refused request, opening a window when none is open. */
  private recordFailure(client: string): void {
    const now = this.now();
    const open = this.windows.get(client);
    if (open && open.endsAt > now) {
      open.failures++;
      return;
    }
    // Re-insert, so the Map order stays the order in which windows end.
    this.windows.delete(client);
    this.windows.set(client, { failures: 1, endsAt: now + this.windowMs });
    for (const [key, { endsAt }] of this.windows) {
      if (endsAt > now && this.windows.size <= this.maxEntries) break;
      this.windows.delete(key);
    }
  }
}
