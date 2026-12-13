/**
 * Links from a workflow trigger's `ref` to the object it names (a webhook,
 * schedule or file watcher) on that object's list page. The list pages take
 * the ref as a route parameter (`/webhooks/:ref`) and mark that entry. Pure:
 * no router or DOM dependencies.
 *
 * @module
 */

/** List page route of each built-in trigger type whose `ref` names an object. */
const REF_ROUTES: Record<string, string> = {
  schedule: "/schedules",
  webhook: "/webhooks",
  filewatcher: "/filewatchers",
};

/**
 * The link to the object a trigger's `ref` names, on its list page.
 *
 * @param type - The trigger type
 * @param ref - The trigger's ref (webhook slug, schedule id, file watcher slug)
 * @returns The hash link (e.g. `#/webhooks/github-push`), or null when the
 *   type has no list page or the ref is empty
 */
export function triggerRefHref(type: string, ref: string | undefined): string | null {
  const route = REF_ROUTES[type];
  if (!route || !ref) return null;
  return `#${route}/${encodeURIComponent(ref)}`;
}
