/**
 * Frontend registry of chat card renderers, one per card type (see
 * ARCHITECTURE.md, "Chat cards"). The backend registry (`src/present/`)
 * decides which types the agent may present; this one decides how they look.
 *
 * A type without a renderer is shown as a fallback card with its summary.
 */

import type { IconComponentProps } from "phosphor-svelte";
import type { Component } from "svelte";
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

/** How one card type is rendered. */
export interface Presenter {
  /** The card body. It loads the object live and renders it inside `PresentCard`. */
  component: Component<PresenterProps>;
  /** Icon shown in the card header. */
  icon: Component<IconComponentProps>;
  /** The object's page, built from the ref; never a URL the agent wrote. */
  href?: (entry: PresentEntry) => string | undefined;
  /** The parent object's page, linked when the object is gone (a run's workflow). */
  parent?: (entry: PresentEntry) => PresentLink | undefined;
}

const presenters = new Map<string, Presenter>();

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
