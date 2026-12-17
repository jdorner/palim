/**
 * Chat card renderers that extensions contribute (`manifest.ui.presenters`):
 * turns the extension list into registry entries and keeps the presenter
 * registry in step with it (see ARCHITECTURE.md, "Chat cards").
 *
 * The functions here take the icon resolver as a parameter, so they stay free
 * of Svelte component imports and can be tested with `bun test`.
 *
 * @module
 */

import type { IconComponentProps } from "phosphor-svelte";
import type { Component } from "svelte";
import type { ExtensionInfo, ExtensionUiPresenter } from "$shared/extensions";
import type { PresentEntry } from "$shared/present";
import { type Presenter, registerPresenter } from "./presenters";

/** Placeholder for the entry's ref in a card link's `path`. */
const REF_PLACEHOLDER = "{ref}";

/**
 * Builds the "Open" link of an extension card: a page of the extension, a
 * sub-path in which `{ref}` stands for the URL-encoded ref, and the declared
 * fields of the entry's `data` as query parameters (strings as they are, other
 * values as JSON; absent fields are left out).
 *
 * @param extensionName - Owning extension
 * @param link - The declared link
 * @param entry - The card's entry: its ref, and its data for the query
 * @returns The hash route
 */
export function extensionCardHref(
  extensionName: string,
  link: { page: string; path?: string; query?: readonly string[] },
  entry: Pick<PresentEntry, "ref" | "data">,
): string {
  const base = `#/ext-page/${encodeURIComponent(extensionName)}/${encodeURIComponent(link.page)}`;
  const path = (link.path ?? "").split(REF_PLACEHOLDER).join(encodeURIComponent(entry.ref)).replace(/^\/+/, "");
  const params = new URLSearchParams();
  for (const key of link.query ?? []) {
    const value = entry.data && Object.hasOwn(entry.data, key) ? entry.data[key] : undefined;
    if (value === undefined || value === null) continue;
    params.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  const query = params.size > 0 ? `?${params}` : "";
  return `${path ? `${base}/${path}` : base}${query}`;
}

/**
 * Lists the card renderers of the enabled extensions whose build produced a
 * module. A renderer whose build failed is left out, so its cards fall back
 * to the summary.
 *
 * @param extensions - The extension list from the API
 * @param resolveIcon - Maps an icon name to a component (null when unknown)
 * @returns One item per renderer; `key` changes when the renderer does (rebuild, new icon or link)
 */
export function extensionPresenterEntries(
  extensions: readonly ExtensionInfo[],
  resolveIcon: (name: string) => Component | null,
): { type: string; presenter: Presenter; key: string }[] {
  const result: { type: string; presenter: Presenter; key: string }[] = [];
  for (const ext of extensions) {
    if (!ext.enabled) continue;
    for (const declared of ext.ui?.presenters ?? []) {
      if (!declared.module) continue;
      result.push({
        type: declared.type,
        presenter: toPresenter(ext, declared, declared.module, resolveIcon),
        key: JSON.stringify([ext.version, declared]),
      });
    }
  }
  return result;
}

/**
 * Builds the registry entry of one extension card renderer.
 *
 * @param ext - Owning extension
 * @param declared - The renderer from the extension list
 * @param module - URL of its compiled module
 * @param resolveIcon - Maps an icon name to a component
 * @returns The presenter
 */
function toPresenter(
  ext: ExtensionInfo,
  declared: ExtensionUiPresenter,
  module: string,
  resolveIcon: (name: string) => Component | null,
): Presenter {
  const icon = declared.icon ? resolveIcon(declared.icon) : null;
  const link = declared.link;
  return {
    extension: {
      extension: { name: ext.name, version: ext.version },
      module,
      ...(declared.css ? { css: declared.css } : {}),
    },
    ...(icon ? { icon: icon as Component<IconComponentProps> } : {}),
    ...(link ? { href: (entry: PresentEntry) => extensionCardHref(ext.name, link, entry) } : {}),
  };
}

/**
 * Keeps the presenter registry in step with the extension list: registers
 * the renderers of enabled extensions and removes those that went away. A
 * renderer is replaced only when its declaration changed (e.g. a rebuild gave
 * it a new module URL), so open cards do not remount on every list refetch.
 *
 * @param subscribe - Subscribes to the extension list (the `extensions` store)
 * @param resolveIcon - Maps an icon name to a component
 * @returns Stops syncing and unregisters every renderer it registered
 */
export function syncExtensionPresenters(
  subscribe: (callback: (extensions: ExtensionInfo[]) => void) => () => void,
  resolveIcon: (name: string) => Component | null,
): () => void {
  const registered = new Map<string, { key: string; off: () => void }>();
  const unsubscribe = subscribe((extensions) => {
    const next = new Map(extensionPresenterEntries(extensions, resolveIcon).map((item) => [item.type, item]));
    for (const [type, current] of registered) {
      if (!next.has(type)) {
        current.off();
        registered.delete(type);
      }
    }
    for (const { type, presenter, key } of next.values()) {
      const current = registered.get(type);
      if (current?.key === key) continue;
      current?.off();
      registered.set(type, { key, off: registerPresenter(type, presenter) });
    }
  });
  return () => {
    unsubscribe();
    for (const { off } of registered.values()) off();
    registered.clear();
  };
}
