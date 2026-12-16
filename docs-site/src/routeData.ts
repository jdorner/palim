/**
 * Starlight route middleware: puts the site's base path in front of the hero
 * buttons' links.
 *
 * Pages write these links as absolute site paths (`/start/installation/`), like
 * every other link. `rehypeBaseLinks` adds the base to links in the page body,
 * but hero actions come from the frontmatter, which Starlight renders as is.
 *
 * @module
 */
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";

/** The base path without its trailing slash, e.g. `/palim`. */
const BASE = import.meta.env.BASE_URL.replace(/\/+$/, "");

export const onRequest = defineRouteMiddleware((context) => {
  const actions = context.locals.starlightRoute.entry.data.hero?.actions;
  if (!BASE || !actions) return;
  for (const action of actions) {
    const { link } = action;
    if (link.startsWith("/") && !link.startsWith("//") && link !== BASE && !link.startsWith(`${BASE}/`)) {
      action.link = `${BASE}${link}`;
    }
  }
});
