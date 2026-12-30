/**
 * The documentation screenshots: one entry per image in
 * `docs-site/src/assets/screenshots/<name>.png`.
 *
 * Add an entry here to add a screenshot; `bun run screenshots` (in
 * `docs-site/`) recreates all of them, `--only <name>` a single one.
 *
 * @module
 */

import type { CapturePage } from "./browser";
import type { DemoInstance } from "./demoInstance";
import { type ErrorReportData, type QuickstartData, runQuickstart, type SeededData } from "./seed";

/** One screenshot. */
export interface Shot {
  /** File name without extension; also what `--only` matches. */
  name: string;
  /** UI route, built from the seeded IDs; the script prefixes the `/#` of the hash router. */
  path: (data: SeededData) => string;
  /** CSS selector that is present once the page shows what the shot is about. */
  waitFor: string;
  /** Optional steps before opening the page; may add to the seeded data that `path` uses. */
  before?: (demo: DemoInstance, data: SeededData, log: (line: string) => void) => Promise<void>;
  /** Optional steps after loading, e.g. opening a panel. */
  prepare?: (page: CapturePage) => Promise<void>;
  /**
   * Page expression that yields the part of the viewport to capture
   * (`{ x, y, width, height }` in CSS pixels, or `null` when it is missing).
   * Without it the whole viewport is captured. A small region stays legible
   * where a whole page would be scaled down to the docs' content column.
   */
  region?: string;
  /** Viewport height in CSS pixels, for a region taller than the default 800. */
  height?: number;
  /** Needs the quickstart flow seeded (`seed.ts`), which takes several minutes. */
  quickstart?: boolean;
  /** Needs the error report recipe seeded (`seed.ts`), which takes several minutes. */
  errorReports?: boolean;
}

/**
 * The quickstart data of a seed that included it.
 *
 * @param data - The seeded data
 * @returns Its quickstart part
 * @throws When the seed ran without the quickstart flow
 */
function qs(data: SeededData): QuickstartData {
  if (!data.quickstart) throw new Error("The seed ran without the quickstart flow");
  return data.quickstart;
}

/**
 * The error report data of a seed that included it.
 *
 * @param data - The seeded data
 * @returns Its error report part
 * @throws When the seed ran without the error report flow
 */
function er(data: SeededData): ErrorReportData {
  if (!data.errorReports) throw new Error("The seed ran without the error report flow");
  return data.errorReports;
}

/**
 * Waits until the workflow graph is drawn: every node laid out, visible, and
 * faded in. Svelte Flow renders nodes hidden until it has measured them, so
 * the nodes being present is not enough on a busy machine.
 *
 * @param page - The capture page
 */
async function showGraph(page: CapturePage): Promise<void> {
  await page.waitFor(".svelte-flow__node");
  await page.evaluate(`new Promise((resolve) => {
    const ready = () => {
      const nodes = [...document.querySelectorAll(".svelte-flow__node")];
      return nodes.length > 0 && nodes.every((n) => {
        const style = getComputedStyle(n);
        const box = n.getBoundingClientRect();
        // The graph wrapper fades in too, so every ancestor must be opaque.
        let opaque = true;
        for (let el = n; el; el = el.parentElement) {
          if (Number(getComputedStyle(el).opacity) !== 1) opaque = false;
        }
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        // Laid out, faded in, inside the window, and painted on top at its centre.
        return (
          style.visibility !== "hidden" &&
          opaque &&
          box.width > 0 &&
          x > 0 && x < innerWidth && y > 0 && y < innerHeight &&
          n.contains(document.elementFromPoint(x, y))
        );
      });
    };
    const deadline = Date.now() + 15000;
    const check = () => (ready() || Date.now() > deadline ? resolve(true) : setTimeout(check, 100));
    check();
  })`);
  // The viewport fits the graph with a short animation once the nodes are measured.
  await Bun.sleep(500);
}

/**
 * Waits for an opened chat's last answer.
 *
 * @param page - The capture page
 */
async function showChat(page: CapturePage): Promise<void> {
  // Shown under an assistant answer once it is complete.
  await page.waitForText("Regenerate");
  // No blinking cursor in the message box.
  await page.evaluate("document.activeElement?.blur()");
}

/**
 * Clicks a node of the workflow graph and waits for its detail panel.
 *
 * @param page - The capture page
 * @param label - Text on the node, e.g. its step slug
 * @param panelText - Text that is visible once the panel is open
 */
async function openNode(page: CapturePage, label: string, panelText: string): Promise<void> {
  await page.evaluate(
    `[...document.querySelectorAll(".svelte-flow__node")].find((n) => n.textContent.includes(${JSON.stringify(label)}))?.click()`,
  );
  await page.waitForText(panelText);
  // The docked panel slides in (200 ms width transition).
  await Bun.sleep(500);
}

/**
 * Selects a tab of a page with tabs (Settings, Users) and waits for its
 * content. Settings remembers the last tab, so every Settings shot picks its
 * own.
 *
 * @param page - The capture page
 * @param tab - Start of the visible tab label, e.g. "Secrets" (Users adds a count)
 * @param contentText - Text that is visible once the tab's content has loaded
 */
async function openTab(page: CapturePage, tab: string, contentText: string): Promise<void> {
  await page.evaluate(
    `[...document.querySelectorAll("[role='tab']")].find((t) => t.textContent.trim().startsWith(${JSON.stringify(tab)}))?.click()`,
  );
  await page.waitForText(contentText);
  // The underline of the previous tab fades out.
  await Bun.sleep(500);
}

/** Region of the Settings tabs and the content of the selected one. */
const SETTINGS_TAB_REGION = `(() => {
  const list = document.querySelector("[role='tablist']");
  const panel = document.querySelector("[role='tabpanel'][data-state='active']");
  if (!list || !panel) return null;
  const a = list.getBoundingClientRect(), b = panel.getBoundingClientRect();
  const x = Math.max(0, Math.min(a.left, b.left) - 8), y = Math.max(0, a.top - 8);
  return { x, y, width: Math.min(innerWidth, b.right + 8) - x, height: Math.min(innerHeight, b.bottom + 8) - y };
})()`;

/**
 * Region of the first element a selector matches, widened by a margin.
 *
 * @param selector - CSS selector
 * @param margin - Space around the element in CSS pixels
 * @returns Page expression for {@link Shot.region}
 */
function elementRegion(selector: string, margin = 8): string {
  return `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = Math.max(0, r.left - ${margin}), y = Math.max(0, r.top - ${margin});
    return { x, y, width: Math.min(innerWidth, r.right + ${margin}) - x, height: Math.min(innerHeight, r.bottom + ${margin}) - y };
  })()`;
}

/**
 * Region of the open step detail panel (docked mode), cut off below its last
 * content so a short result does not come with an empty panel.
 */
const STEP_PANEL_REGION = `(() => {
  const panel = [...document.querySelectorAll(".w-95")].find((el) => el.getBoundingClientRect().width > 0);
  if (!panel) return null;
  const r = panel.getBoundingClientRect();
  let bottom = r.top;
  for (const el of panel.querySelectorAll("*")) {
    const b = el.getBoundingClientRect();
    if (el.childElementCount === 0 && b.height > 0) bottom = Math.max(bottom, b.bottom);
  }
  return { x: r.left, y: r.top, width: r.width, height: Math.min(r.bottom, bottom + 32) - r.top };
})()`;

/** All screenshots, in capture order. */
export const SHOTS: Shot[] = [
  {
    name: "chat",
    path: (d) => `/chat/${d.chatId}`,
    // The chat list entry of the seeded conversation.
    waitFor: "[title^='Which workflows']",
    prepare: (page) => showChat(page),
  },
  {
    name: "workflows-list",
    path: () => "/workflows",
    waitFor: "table tbody tr",
    region: elementRegion("table"),
  },
  {
    name: "workflow-editor",
    path: () => "/workflows/ticket-triage",
    waitFor: ".svelte-flow__node",
  },
  {
    name: "workflow-edit",
    path: () => "/workflows/ticket-triage",
    waitFor: ".svelte-flow__node",
    async prepare(page) {
      await page.evaluate(
        `[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Edit")?.click()`,
      );
      await page.waitForText("Save");
      await openNode(page, "classify", "Prompt");
    },
    region: STEP_PANEL_REGION,
    // Tall enough for the whole panel, output schema included.
    height: 1100,
  },
  {
    name: "workflow-run",
    path: (d) => `/workflows/ticket-triage/runs/${d.triageRunId}`,
    waitFor: ".svelte-flow__node",
  },
  {
    name: "workflow-run-step",
    path: (d) => `/workflows/ticket-triage/runs/${d.triageRunId}`,
    waitFor: ".svelte-flow__node",
    prepare: (page) => openNode(page, "classify", "Result"),
    region: STEP_PANEL_REGION,
  },
  {
    name: "schedules",
    path: () => "/schedules",
    waitFor: "table tbody tr",
    region: elementRegion("table"),
  },
  {
    name: "file-watchers",
    path: () => "/filewatchers",
    waitFor: "table tbody tr",
    region: elementRegion("table"),
  },
  {
    name: "webhooks",
    path: () => "/webhooks",
    waitFor: "table tbody tr",
    region: elementRegion("table"),
  },
  {
    name: "connections",
    path: () => "/connections",
    waitFor: "table tbody tr",
    region: elementRegion("table"),
  },
  {
    name: "settings",
    path: () => "/settings",
    waitFor: "[role='tablist']",
    prepare: (page) => openTab(page, "Models", "Default Model"),
  },
  {
    name: "settings-secrets",
    path: () => "/settings",
    waitFor: "[role='tablist']",
    prepare: (page) => openTab(page, "Secrets", "SLACK_WEBHOOK_URL"),
    region: SETTINGS_TAB_REGION,
  },
  {
    name: "settings-variables",
    path: () => "/settings",
    waitFor: "[role='tablist']",
    prepare: (page) => openTab(page, "Variables", "OUTBOX_DIR"),
    region: SETTINGS_TAB_REGION,
  },
  {
    name: "settings-extensions",
    path: () => "/settings",
    waitFor: "[role='tablist']",
    prepare: (page) => openTab(page, "Extensions", "extension-hub"),
    region: elementRegion("table"),
    height: 1400,
  },
  {
    name: "datatables-view",
    path: () => "/ext-page/datatables/tables/t/tickets",
    waitFor: "body",
    prepare: (page) => page.waitForText("Charged twice"),
    // From the table's title row down to the row count under the grid.
    region: `(() => {
      const back = [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Back"));
      const hint = [...document.querySelectorAll("*")].find((e) => e.children.length === 0 && e.textContent.includes("Double-click a cell"));
      const table = document.querySelector("table");
      if (!back || !hint || !table) return null;
      const t = table.getBoundingClientRect();
      const x = Math.max(0, t.left - 8), y = Math.max(0, back.getBoundingClientRect().top - 8);
      return { x, y, width: Math.min(innerWidth, t.right + 8) - x, height: Math.min(innerHeight, hint.getBoundingClientRect().bottom + 8) - y };
    })()`,
  },
  {
    name: "hub-catalog",
    path: () => "/ext-page/extension-hub/hub",
    waitFor: "body",
    prepare: (page) => page.waitForText("ticket-tools"),
    // Only the table: the source's header line shows its local path.
    region: elementRegion("table"),
  },
  {
    name: "users",
    path: () => "/users",
    waitFor: "[role='tablist']",
    prepare: (page) => openTab(page, "Users", "Maria Keller"),
    region: elementRegion("table"),
  },
  {
    name: "roles",
    path: () => "/users",
    waitFor: "[role='tablist']",
    prepare: (page) => openTab(page, "Roles", "editor"),
    region: elementRegion("[role='tabpanel'][data-state='active'] table"),
  },
  {
    name: "quickstart-web-fetch",
    path: () => "/settings",
    waitFor: "[role='tablist']",
    quickstart: true,
    async prepare(page) {
      await page.evaluate(
        `[...document.querySelectorAll("[role='tab']")].find((t) => t.textContent.includes("Extensions"))?.click()`,
      );
      await page.waitForText("web-fetch");
      // The Web Fetch row in the middle of the viewport.
      await page.evaluate(
        `[...document.querySelectorAll("tbody tr")].find((r) => r.textContent.includes("web-fetch"))?.scrollIntoView({ block: "center" })`,
      );
    },
    // The web-fetch row with a few rows of context, across the table's width.
    region: `(() => {
      const row = [...document.querySelectorAll("tbody tr")].find((r) => r.textContent.includes("web-fetch"));
      if (!row) return null;
      const t = row.closest("table").getBoundingClientRect();
      const r = row.getBoundingClientRect();
      const y = Math.max(0, r.top - 160);
      return { x: Math.max(0, t.left - 8), y, width: Math.min(innerWidth, t.right + 8) - Math.max(0, t.left - 8), height: Math.min(innerHeight, r.bottom + 160) - y };
    })()`,
  },
  {
    name: "quickstart-chat",
    path: (d) => `/chat/${qs(d).chatId}`,
    waitFor: "[title^='Summarize the top 5']",
    quickstart: true,
    prepare: (page) => showChat(page),
  },
  {
    name: "quickstart-workflow",
    path: (d) => `/workflows/${qs(d).workflow}`,
    waitFor: ".svelte-flow__node",
    quickstart: true,
  },
  {
    name: "quickstart-run",
    before: runQuickstart,
    path: (d) => `/workflows/${qs(d).workflow}/runs/${qs(d).runId}`,
    waitFor: ".svelte-flow__node",
    quickstart: true,
  },
  {
    name: "error-reports-chat",
    path: (d) => `/chat/${er(d).chatId}`,
    waitFor: "[title^='Create a workflow with the trigger']",
    errorReports: true,
    prepare: (page) => showChat(page),
  },
  {
    name: "error-reports-workflow",
    path: (d) => `/workflows/${er(d).workflow}`,
    waitFor: ".svelte-flow__node",
    errorReports: true,
    prepare: (page) => showGraph(page),
  },
  {
    name: "error-reports-run",
    path: (d) => `/workflows/${er(d).workflow}/runs/${er(d).runId}`,
    waitFor: ".svelte-flow__node",
    errorReports: true,
    prepare: (page) => showGraph(page),
  },
];
