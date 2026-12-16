// @ts-check
/**
 * Puts the site's base path in front of absolute links.
 *
 * The pages link to each other with absolute site paths such as
 * `/guide/portal/#setting-it-up`. On a site served below a subpath (GitHub
 * Pages: `https://<user>.github.io/palim/`) these must become
 * `/palim/guide/portal/#setting-it-up`, which Astro does not do for links
 * written in Markdown. This plugin does it, so the pages stay independent of
 * where the site is served.
 *
 * It must run before `starlight-links-validator`, which expects links that
 * carry the base: user rehype plugins run before those of integrations.
 *
 * @module
 */

import { visit } from "unist-util-visit";

/**
 * The rehype plugin.
 *
 * @param {{ base: string }} options - The site's base path, as in `astro.config.mjs`
 * @returns {(tree: import("hast").Root) => void} The transformer
 */
export default function rehypeBaseLinks({ base }) {
  const prefix = base.replace(/\/+$/, "");
  return (tree) => {
    if (!prefix) return;
    visit(tree, "element", (node) => {
      if (node.tagName !== "a") return;
      const href = node.properties?.href;
      // Only site paths: protocol-relative URLs (`//host`) point elsewhere, and
      // a link that already carries the base must not get it twice.
      if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) return;
      if (href === prefix || href.startsWith(`${prefix}/`)) return;
      node.properties.href = `${prefix}${href}`;
    });
  };
}
