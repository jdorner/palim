/**
 * The selected tab of a page, remembered per browser session (DESIGN.md §5.6),
 * so returning to the page restores it.
 *
 * @module
 */

/** A tab value kept in `sessionStorage` under a page-specific key. */
export class PersistedTab<T extends string = string> {
  /** Tabs chosen in this page instance, by storage key; reactive. */
  #chosen = $state<Record<string, T>>({});

  readonly #key: () => string;
  readonly #fallback: T;
  readonly #allowed: readonly T[] | undefined;

  /**
   * @param key - `sessionStorage` key, unique per page. A function is read again
   *   on every access, for pages that show one of several objects (e.g. one key
   *   per workflow while the route parameter changes).
   * @param fallback - Tab shown when none is stored
   * @param allowed - Valid tab values; a stored value outside them falls back
   */
  constructor(key: string | (() => string), fallback: T, allowed?: readonly T[]) {
    this.#key = typeof key === "function" ? key : () => key;
    this.#fallback = fallback;
    this.#allowed = allowed;
  }

  /** The selected tab: chosen in this session, else stored, else the fallback. */
  get value(): T {
    const key = this.#key();
    return this.#chosen[key] ?? this.#stored(key) ?? this.#fallback;
  }

  /**
   * Selects a tab and remembers it.
   *
   * @param tab - The tab to select
   */
  set(tab: T): void {
    const key = this.#key();
    this.#chosen[key] = tab;
    try {
      sessionStorage.setItem(key, tab);
    } catch {
      // Storage unavailable: the tab is kept only while the page stays open.
    }
  }

  /**
   * Reads a valid stored tab.
   *
   * @param key - Storage key
   * @returns The stored tab, or null when none (or an unknown one) is stored
   */
  #stored(key: string): T | null {
    let stored: string | null = null;
    try {
      stored = sessionStorage.getItem(key);
    } catch {
      // Storage unavailable: nothing stored.
    }
    if (stored === null || (this.#allowed && !this.#allowed.includes(stored as T))) return null;
    return stored as T;
  }
}
