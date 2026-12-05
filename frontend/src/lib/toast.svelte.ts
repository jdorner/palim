/**
 * App-wide transient feedback: the bottom-right notices shown by `Toaster`.
 * Core pages call `toast.success()` / `toast.error()` / `toast.info()`;
 * extension pages reach the same notices through `palim.notify`.
 *
 * Successes and infos disappear after a few seconds. Errors stay until the
 * user dismisses them, so a server message can be read in full.
 *
 * @module
 */

/** Look and urgency of a toast. */
export type ToastKind = "success" | "error" | "info";

/** One visible toast. */
export interface ToastItem {
  /** Unique id, for dismissing and keyed rendering. */
  id: number;
  /** Text shown to the user. */
  message: string;
  /** Look and urgency. */
  kind: ToastKind;
}

/** How long a success or info toast stays visible. */
export const TOAST_DURATION_MS = 4000;
/** At most this many toasts are shown; the oldest goes first. */
const MAX_TOASTS = 3;

class ToastStore {
  /** The toasts currently shown, oldest first. */
  items = $state<ToastItem[]>([]);

  #nextId = 1;
  #timers = new Map<number, ReturnType<typeof setTimeout>>();

  /**
   * Shows a toast. Repeating the message of a visible toast replaces it, so a
   * repeated action restarts its timeout instead of stacking copies.
   *
   * @param message - Text to show; empty text shows nothing
   * @param kind - Look and urgency (default `info`)
   * @returns The toast's id, or 0 when nothing was shown
   */
  show(message: string, kind: ToastKind = "info"): number {
    if (!message) return 0;
    for (const item of this.items) {
      if (item.message === message && item.kind === kind) this.dismiss(item.id);
    }
    const id = this.#nextId++;
    this.items = [...this.items, { id, message, kind }];
    while (this.items.length > MAX_TOASTS) {
      const oldest = this.items[0];
      if (oldest) this.dismiss(oldest.id);
    }
    if (kind !== "error") {
      this.#timers.set(
        id,
        setTimeout(() => this.dismiss(id), TOAST_DURATION_MS),
      );
    }
    return id;
  }

  /**
   * Shows a success toast that disappears after a few seconds.
   *
   * @param message - Text to show
   * @returns The toast's id
   */
  success(message: string): number {
    return this.show(message, "success");
  }

  /**
   * Shows an error toast that stays until dismissed.
   *
   * @param message - Text to show, usually the server's reason
   * @returns The toast's id
   */
  error(message: string): number {
    return this.show(message, "error");
  }

  /**
   * Shows an info toast that disappears after a few seconds.
   *
   * @param message - Text to show
   * @returns The toast's id
   */
  info(message: string): number {
    return this.show(message, "info");
  }

  /**
   * Hides a toast. Unknown ids are ignored.
   *
   * @param id - The toast's id
   */
  dismiss(id: number): void {
    const timer = this.#timers.get(id);
    if (timer) clearTimeout(timer);
    this.#timers.delete(id);
    this.items = this.items.filter((item) => item.id !== id);
  }

  /** Hides all toasts. */
  clear(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.items = [];
  }
}

/** The app-wide toast list. */
export const toast = new ToastStore();
