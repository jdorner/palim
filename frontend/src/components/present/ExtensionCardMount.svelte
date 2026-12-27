<script lang="ts">
import { untrack } from "svelte";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { createPalimHost, loadExtensionStylesheet } from "$lib/extensions/extensionHost";
import { t } from "$lib/i18n.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { Presenter } from "$lib/present/presenters";
import { toast } from "$lib/toast.svelte";
import type { MountExtensionPresenter, PalimCard, PalimConfirmOptions } from "$shared/extensionUi";
import type { PresentEntry } from "$shared/present";
import PresentCard from "./PresentCard.svelte";

/**
 * A chat card whose body an extension compiled (`manifest.ui.presenters`).
 * Draws the frame (icon, ref, "Open"), imports the module, and mounts the
 * body with a host object and the entry. The body can switch the card to
 * "No longer available" via `card.gone()` and tell the agent about an action
 * via `card.note(action)`. A module that fails to load or
 * mount leaves the summary, as a card without a renderer does.
 */
interface Props {
  entry: PresentEntry;
  /** The type's presenter; must carry `extension`. */
  presenter: Presenter & { extension: NonNullable<Presenter["extension"]> };
}

let { entry, presenter }: Props = $props();
const note = cardNoter(() => entry);

let target: HTMLDivElement | undefined = $state();
let loading = $state(true);
let failed = $state(false);
let gone = $state(false);

let confirmRequest: { options: PalimConfirmOptions; resolve: (ok: boolean) => void } | null = $state(null);

function requestConfirm(options: PalimConfirmOptions): Promise<boolean> {
  // A newer request supersedes (cancels) a pending one.
  confirmRequest?.resolve(false);
  return new Promise((resolve) => {
    confirmRequest = { options, resolve };
  });
}

function settleConfirm(ok: boolean): void {
  const request = confirmRequest;
  confirmRequest = null;
  request?.resolve(ok);
}

$effect(() => {
  const el = target;
  if (!el) return;

  // Track only the target element; the parent re-creates this component when
  // the presenter (module URL) changes. Building the host reads reactive state
  // (i18n catalogs), which must not remount the card either.
  const { source, current } = untrack(() => ({ source: presenter.extension, current: entry }));
  const { host, dispose } = untrack(() =>
    createPalimHost({
      extension: source.extension,
      pageId: "",
      pageRoute: null,
      notify: (message, kind) => toast.show(message, kind),
      confirm: requestConfirm,
    }),
  );
  const unloadStylesheet = loadExtensionStylesheet(source.extension.name, source.css);
  const card: PalimCard = {
    entry: current,
    gone: () => {
      gone = true;
    },
    note: (action) => note(String(action)),
  };

  let cancelled = false;
  let unmount: (() => void) | null = null;
  import(/* @vite-ignore */ source.module)
    .then((mod: { default?: MountExtensionPresenter }) => {
      if (cancelled) return;
      if (typeof mod.default !== "function") throw new Error("Card module has no default export");
      unmount = mod.default(el, host, card);
    })
    .catch((err: unknown) => {
      if (cancelled) return;
      console.error(`Failed to mount card "${current.type}" of extension "${source.extension.name}":`, err);
      failed = true;
    })
    .finally(() => {
      if (!cancelled) loading = false;
    });

  return () => {
    cancelled = true;
    try {
      unmount?.();
    } catch (err) {
      console.error(`Failed to unmount card "${current.type}" of extension "${source.extension.name}":`, err);
    }
    unloadStylesheet();
    dispose();
    settleConfirm(false);
  };
});
</script>

<PresentCard
  title={entry.ref}
  summary={entry.summary}
  icon={presenter.icon}
  href={presenter.href?.(entry)}
  {loading}
  {gone}
  parent={presenter.parent?.(entry)}
  keepBody
>
  {#if failed}
    <p class="text-muted-foreground">{entry.summary}</p>
  {/if}
  <div bind:this={target} class={{ hidden: failed }}></div>
</PresentCard>

<AlertDialog
  open={confirmRequest !== null}
  title={confirmRequest?.options.title}
  description={confirmRequest?.options.message}
  confirmLabel={confirmRequest?.options.confirmLabel ?? t("common.confirm")}
  confirmVariant={confirmRequest?.options.destructive ? "destructive" : "default"}
  onConfirm={() => settleConfirm(true)}
  onCancel={() => settleConfirm(false)}
/>
