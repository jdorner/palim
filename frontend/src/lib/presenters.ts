/**
 * Frontend registry of chat card renderers, one per card type (see
 * ARCHITECTURE.md, "Chat cards"). The backend registry (`src/present/`)
 * decides which types the agent may present; this one decides how they look.
 *
 * A type without a renderer is shown as a fallback card with its summary.
 * Built-in types register a Svelte component (`builtinPresenters.ts`);
 * extension types register the compiled module their manifest declares
 * (`extensionPresenters.ts`). The registry is reactive, so cards rendered
 * before the extension list arrives pick up their renderer.
 */

import type { IconComponentProps } from "phosphor-svelte";
import type { Component } from "svelte";
import { SvelteMap } from "svelte/reactivity";
import type { PresentEntry } from "$shared/present";

/** Props every card component receives. */
export interface PresenterProps {
  /** The entry the agent presented. */
  entry: PresentEntry;
}

/** A link from a card to an object's page. */
export interface PresentLink {
  /** Hash route, e.g. `#/workflows/daily`. */
  href: string;
  /** Visible label (already translated). */
  label: string;
}

/** A card body compiled from an extension (`manifest.ui.presenters`). */
export interface ExtensionPresenterModule {
  /** Owning extension. */
  extension: { name: string; version: string };
  /** URL of the compiled module (default export: `MountExtensionPresenter`). */
  module: string;
  /** URL of the extension's stylesheet, if any. */
  css?: string;
}

/** How one card type is rendered: by a host component or by an extension module. */
export interface Presenter {
  /** The card. It loads the object live and renders it inside `PresentCard`. */
  component?: Component<PresenterProps>;
  /** The card body an extension compiled; the host draws the frame around it. */
  extension?: ExtensionPresenterModule;
  /** Icon shown in the card header (default: a generic card icon). */
  icon?: Component<IconComponentProps>;
  /** The object's page, built from the ref; never a URL the agent wrote. */
  href?: (entry: PresentEntry) => string | undefined;
  /** The parent object's page, linked when the object is gone (a run's workflow). */
  parent?: (entry: PresentEntry) => PresentLink | undefined;
}

const presenters = new SvelteMap<string, Presenter>();

/**
 * Registers the renderer for a card type.
 *
 * @param type - The card type
 * @param presenter - How to render it
 * @returns A function that unregisters it again
 */
export function registerPresenter(type: string, presenter: Presenter): () => void {
  presenters.set(type, presenter);
  return () => {
    if (presenters.get(type) === presenter) presenters.delete(type);
  };
}

/**
 * Looks up the renderer for a card type.
 *
 * @param type - The card type
 * @returns The renderer, or `undefined` when the type has none
 */
export function getPresenter(type: string): Presenter | undefined {
  return presenters.get(type);
}
