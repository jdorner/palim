/**
 * The Comark plugin list every markdown render site shares (chat, job logs,
 * workflow runs, portal task bodies).
 *
 * Markdown rendered here comes from LLM output, tool and job logs, push
 * messages, workflow prompts and human task bodies, so none of it is trusted.
 * Two rules keep it from injecting script:
 *
 * - The `html` plugin is left out, so raw HTML stays literal text.
 * - The `security` plugin runs last: it drops the dangerous tags and strips
 *   event-handler attributes and `javascript:` / `vbscript:` URLs from
 *   whatever is left.
 *
 * Two plugins are left out because they rewrite plain text that logs and LLM
 * output contain all the time:
 *
 * - `attributes` treats `{...}` after any token as an attribute block and
 *   drops it, which truncates the raw tool-call JSON in job logs
 *   (`exec {"command":...}`).
 * - `components` (MDC syntax: `:name{…}`, `::block`, `[text]` spans) turns
 *   every `[…]` into a bare span, so JSON arrays lose their brackets
 *   (`{"books":[{…}]}` shows as `{"books":{…}}`). Comark's `alert` plugin
 *   reads the `[!NOTE]` marker from such a span, so `githubAlerts` below
 *   replaces it and reads the marker from the text instead.
 *
 * Pass the list with `registerDefaultPlugins: false`, since Comark's defaults
 * include `html`, `attributes` and `components`.
 *
 * @module
 */

import { type ComarkPlugin, defineComarkPlugin, type ElementNode } from "comark";
import frontmatter from "comark/plugins/frontmatter";
import linkify from "comark/plugins/linkify";
import security from "comark/plugins/security";
import taskList from "comark/plugins/task-list";
import { visit } from "comark/utils";

/** Tags removed from rendered markdown together with their content. */
export const BLOCKED_MARKDOWN_TAGS: readonly string[] = [
  "script",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "form",
  "base",
  "meta",
  "link",
  "style",
  "template",
];

/** GitHub alert markers (`> [!NOTE]`) and the `as` value each one sets on its blockquote. */
const ALERT_TYPES: Record<string, string> = {
  NOTE: "note",
  TIP: "tip",
  IMPORTANT: "important",
  WARNING: "warning",
  CAUTION: "caution",
};

/** A leading alert marker plus the whitespace after it. */
const ALERT_MARKER = /^\[!([a-z]+)\]\s*/i;

/**
 * Strips a leading alert marker from the first text child of `node`.
 *
 * @param node - A blockquote or paragraph element
 * @returns The alert type, or `undefined` when the node does not start with a known marker
 */
function takeAlertMarker(node: ElementNode): string | undefined {
  const first = node[2];
  if (typeof first !== "string") return undefined;
  const match = ALERT_MARKER.exec(first);
  const type = match ? ALERT_TYPES[match[1].toUpperCase()] : undefined;
  if (!match || !type) return undefined;
  const rest = first.slice(match[0].length);
  if (rest) node[2] = rest;
  else node.splice(2, 1);
  return type;
}

/**
 * GitHub alerts (`> [!NOTE]`, `> [!WARNING]`, …): sets `as` on the blockquote
 * and removes the marker, like Comark's `alert` plugin, but without needing the
 * `components` plugin to turn the marker into a span first.
 */
const githubAlerts = defineComarkPlugin(() => ({
  name: "github-alerts",
  post(state) {
    visit(
      state.tree,
      (node) => Array.isArray(node) && node[0] === "blockquote",
      (node) => {
        const quote = node as ElementNode;
        let type = takeAlertMarker(quote);
        const para = quote[2];
        if (!type && Array.isArray(para) && para[0] === "p") {
          type = takeAlertMarker(para);
          if (type && para.length === 2) quote.splice(2, 1);
        }
        if (type) quote[1].as = type;
      },
    );
  },
}));

/** Parser options for `<Markdown>`; the plugin list replaces Comark's defaults. */
export const MARKDOWN_PARSER_OPTIONS = { registerDefaultPlugins: false } as const;

/**
 * Builds the shared markdown plugin list.
 *
 * linkify keeps its strict defaults: only URLs with a scheme and emails are
 * linked, so file names like `README.md` (a valid TLD) stay plain text.
 *
 * @param extra - Render-site plugins (e.g. syntax highlighting, Mermaid),
 *   inserted before the `security` plugin so their output is checked too
 * @returns A fresh plugin list, with `security` last
 */
export function createMarkdownPlugins(extra: ComarkPlugin[] = []): ComarkPlugin[] {
  return [
    linkify(),
    frontmatter(),
    githubAlerts(),
    taskList(),
    ...extra,
    security({ blockedTags: [...BLOCKED_MARKDOWN_TAGS] }),
  ];
}
