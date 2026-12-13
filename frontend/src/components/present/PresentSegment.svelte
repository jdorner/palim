<script lang="ts">
import { getPresenter } from "$lib/present/presenters";
import type { PresentEntry } from "$shared/present";
import ExtensionCardMount from "./ExtensionCardMount.svelte";
import PresentCard from "./PresentCard.svelte";
import "../../lib/present/builtinPresenters";
import "../../lib/present/extensionPresenterSync";

/**
 * A card the agent presented in the chat. Renders the type's card component
 * (built in, or compiled from an extension), or the summary when the type has
 * no renderer or the component fails.
 */
interface Props {
  entry: PresentEntry;
}

let { entry }: Props = $props();

const presenter = $derived(getPresenter(entry.type));
</script>

<div class="flex justify-start">
  {#if presenter?.extension}
    {#key presenter}
      <ExtensionCardMount {entry} presenter={{ ...presenter, extension: presenter.extension }} />
    {/key}
  {:else if presenter?.component}
    <svelte:boundary>
      <presenter.component {entry} />
      {#snippet failed()}
        <PresentCard title={entry.ref} summary={entry.summary} icon={presenter.icon} href={presenter.href?.(entry)} />
      {/snippet}
    </svelte:boundary>
  {:else}
    <PresentCard title={entry.ref} summary={entry.summary} />
  {/if}
</div>
