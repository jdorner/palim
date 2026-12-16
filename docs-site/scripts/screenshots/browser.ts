/**
 * Takes screenshots in BrowserOS through its Chrome DevTools Protocol endpoint.
 *
 * Every capture session runs in a fresh, isolated browser context (like an
 * incognito window): no cookies, storage or sign-ins of the BrowserOS profile
 * reach the demo UI, and the context and its window close again at the end.
 * The context pins what makes screenshots consistent: viewport size and pixel
 * density, light color scheme, English locale and the UTC time zone.
 *
 * @module
 */

import { homedir } from "node:os";
import path from "node:path";

/** Fixed screenshot geometry and appearance. */
export interface CaptureOptions {
  /** Viewport width in CSS pixels. */
  width: number;
  /** Viewport height in CSS pixels. */
  height: number;
  /** Device pixel ratio; 2 keeps text sharp on high-density screens. */
  scale: number;
  /** Entries written to `localStorage` before any page script runs. */
  localStorage: Record<string, string>;
  /** Origin the `localStorage` entries belong to. */
  origin: string;
}

/** A rectangle of the viewport in CSS pixels. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A page in the isolated context, ready for navigation and capture. */
export interface CapturePage {
  /**
   * Opens a URL and waits until the selector matches.
   *
   * @param url - Absolute URL
   * @param waitFor - CSS selector that marks the page as rendered
   * @throws When the selector does not match in time
   */
  goto(url: string, waitFor: string): Promise<void>;
  /**
   * Runs an expression in the page and returns its JSON value.
   *
   * @param expression - JavaScript expression, awaited when it is a promise
   * @returns The value
   * @throws When the expression throws
   */
  evaluate<T = unknown>(expression: string): Promise<T>;
  /**
   * Waits until a CSS selector matches an element.
   *
   * @param selector - CSS selector
   * @param timeoutMs - How long to wait
   * @throws When nothing matches in time
   */
  waitFor(selector: string, timeoutMs?: number): Promise<void>;
  /**
   * Waits until the page's visible text contains a string.
   *
   * @param text - Text to look for
   * @param timeoutMs - How long to wait
   * @throws When the text does not appear in time
   */
  waitForText(text: string, timeoutMs?: number): Promise<void>;
  /**
   * Changes the viewport height; the width stays fixed.
   *
   * @param height - Height in CSS pixels
   */
  setHeight(height: number): Promise<void>;
  /**
   * Captures the viewport, or one region of it, as PNG.
   *
   * @param region - Part of the viewport in CSS pixels, relative to the viewport
   *   like `getBoundingClientRect()`; the whole viewport when omitted
   * @returns The PNG bytes
   */
  screenshot(region?: Region): Promise<Uint8Array>;
}

/**
 * Finds the DevTools endpoint of the running BrowserOS: `BROWSEROS_CDP_URL`
 * when set, else the CDP port from BrowserOS's own config file.
 *
 * @returns The HTTP origin of the DevTools endpoint
 * @throws When neither is available
 */
async function cdpOrigin(): Promise<string> {
  if (process.env.BROWSEROS_CDP_URL) return process.env.BROWSEROS_CDP_URL.replace(/\/$/, "");
  const configPath =
    process.env.BROWSEROS_CONFIG ?? path.join(homedir(), ".config/browser-claw/.browseros/config.json");
  const file = Bun.file(configPath);
  if (!(await file.exists())) {
    throw new Error(`BrowserOS config not found at ${configPath}: start BrowserOS or set BROWSEROS_CDP_URL`);
  }
  const port = ((await file.json()) as { ports?: { cdp?: number } }).ports?.cdp;
  if (!port) throw new Error(`No ports.cdp in ${configPath}: set BROWSEROS_CDP_URL`);
  return `http://127.0.0.1:${port}`;
}

/** Minimal CDP client over one browser-level WebSocket (flattened sessions). */
class Cdp {
  #ws: WebSocket;
  #nextId = 0;
  #pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private constructor(ws: WebSocket) {
    this.#ws = ws;
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: { message: string } };
      if (msg.id === undefined) return;
      const waiter = this.#pending.get(msg.id);
      if (!waiter) return;
      this.#pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message));
      else waiter.resolve(msg.result);
    };
    ws.onclose = () => {
      for (const w of this.#pending.values()) w.reject(new Error("BrowserOS closed the DevTools connection"));
      this.#pending.clear();
    };
  }

  /**
   * Connects to the browser target of the BrowserOS DevTools endpoint.
   *
   * @returns The connected client
   * @throws When BrowserOS is not reachable
   */
  static async connect(): Promise<Cdp> {
    const origin = await cdpOrigin();
    const version = await fetch(`${origin}/json/version`)
      .then((r) => r.json() as Promise<{ webSocketDebuggerUrl: string }>)
      .catch(() => {
        throw new Error(`BrowserOS DevTools endpoint not reachable at ${origin}: is BrowserOS running?`);
      });
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error(`Could not open ${version.webSocketDebuggerUrl}`));
    });
    return new Cdp(ws);
  }

  /**
   * Sends a CDP command.
   *
   * @param method - Domain.method
   * @param params - Command parameters
   * @param sessionId - Target session, omitted for browser-level commands
   * @returns The command result
   * @throws When the browser reports an error
   */
  send<T = Record<string, unknown>>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = ++this.#nextId;
    return new Promise<T>((resolve, reject) => {
      this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.#ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  /** Closes the connection. */
  close(): void {
    this.#ws.close();
  }
}

/**
 * Opens an isolated BrowserOS context, hands a configured page to `work`, and
 * disposes the context afterwards, also when `work` throws.
 *
 * @param options - Viewport, storage and origin
 * @param work - Navigates and captures
 * @returns What `work` returns
 * @throws When BrowserOS is unreachable or `work` throws
 */
export async function withCapturePage<T>(options: CaptureOptions, work: (page: CapturePage) => Promise<T>): Promise<T> {
  const cdp = await Cdp.connect();
  const { browserContextId } = await cdp.send<{ browserContextId: string }>("Target.createBrowserContext", {
    disposeOnDetach: true,
  });
  try {
    const { targetId } = await cdp.send<{ targetId: string }>("Target.createTarget", {
      url: "about:blank",
      browserContextId,
    });
    const { sessionId } = await cdp.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
    const send = <R = Record<string, unknown>>(method: string, params: object = {}) =>
      cdp.send<R>(method, params, sessionId);

    await send("Page.enable");
    await send("Runtime.enable");
    const setMetrics = (height: number) =>
      send("Emulation.setDeviceMetricsOverride", {
        width: options.width,
        height,
        deviceScaleFactor: options.scale,
        mobile: false,
      });
    await setMetrics(options.height);
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await send("Emulation.setLocaleOverride", { locale: "en-US" });
    await send("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    // navigator.languages, which the UI picks its language from, follows acceptLanguage.
    const { userAgent } = await cdp.send<{ userAgent: string }>("Browser.getVersion");
    await send("Emulation.setUserAgentOverride", { userAgent, acceptLanguage: "en-US,en" });
    // The capture tab runs in the background, where the browser renders no
    // frames between captures: a CSS transition (the graph fading in, the
    // connection dot turning green) would be caught half-way. Without
    // transitions and animations every state shows at once.
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `{ const s = document.createElement("style"); s.textContent = "*, *::before, *::after { transition: none !important; animation: none !important; }"; document.documentElement.appendChild(s); }`,
    });
    // Seed storage before the app's scripts read it (theme, login token, UI settings).
    const seed = JSON.stringify(options.localStorage);
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `if (location.origin === ${JSON.stringify(options.origin)}) { const s = ${seed}; for (const k in s) localStorage.setItem(k, s[k]); }`,
    });

    const evaluate = async <R>(expression: string): Promise<R> => {
      const res = await send<{ result: { value?: R }; exceptionDetails?: { text: string } }>("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) throw new Error(`Page script failed: ${res.exceptionDetails.text}`);
      return res.result.value as R;
    };
    const waitUntil = async (expression: string, what: string, timeoutMs: number) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        // Errors while the page is navigating count as "not yet".
        if (await evaluate<boolean>(expression).catch(() => false)) return;
        await Bun.sleep(150);
      }
      throw new Error(`Timed out waiting for ${what}`);
    };
    const waitFor = (selector: string, timeoutMs = 15_000) =>
      waitUntil(`!!document.querySelector(${JSON.stringify(selector)})`, selector, timeoutMs);
    const waitForText = (text: string, timeoutMs = 15_000) =>
      waitUntil(`document.body.innerText.includes(${JSON.stringify(text)})`, `text "${text}"`, timeoutMs);
    // Pages with the connection indicator: wait for the live connection, so
    // the dot is green.
    const waitForConnection = () =>
      evaluate(`new Promise((resolve) => {
        const deadline = Date.now() + 10000;
        const check = () => {
          const dot = document.querySelector(".status-indicator");
          const green = !dot || dot.classList.contains("connected");
          green || Date.now() > deadline ? resolve(true) : setTimeout(check, 100);
        };
        check();
      })`);

    // Let web fonts, transitions and late layout settle before capture.
    const settle = async () => {
      await evaluate("document.fonts.ready.then(() => true)");
      await waitForConnection();
      await Bun.sleep(600);
    };

    const page: CapturePage = {
      evaluate,
      waitFor,
      waitForText,
      async goto(url, selector) {
        await send("Page.navigate", { url });
        await waitFor(selector);
        await settle();
      },
      async setHeight(height) {
        await setMetrics(height);
      },
      async screenshot(region) {
        // A long prepare step may outlast a reconnect: capture with the dot green.
        await waitForConnection();
        // A clip is in CSS pixels of the document, not the viewport, so a
        // scrolled page shifts it; scale 1 keeps the viewport's pixel ratio.
        const scroll = region ? await evaluate<{ x: number; y: number }>("({ x: scrollX, y: scrollY })") : undefined;
        const clip = region && scroll && { ...region, x: region.x + scroll.x, y: region.y + scroll.y, scale: 1 };
        const { data } = await send<{ data: string }>("Page.captureScreenshot", { format: "png", clip });
        return Buffer.from(data, "base64");
      },
    };
    return await work(page);
  } finally {
    await cdp.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
    cdp.close();
  }
}
