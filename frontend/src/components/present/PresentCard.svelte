<script lang="ts">
import type { IconComponentProps } from "phosphor-svelte";
import ArrowSquareOutIcon from "phosphor-svelte/lib/ArrowSquareOutIcon";
import CardsIcon from "phosphor-svelte/lib/CardsIcon";
import type { Component, Snippet } from "svelte";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { buttonVariants } from "$lib/components/ui/button/button.svelte";
import { Card } from "$lib/components/ui/card";
import { t } from "$lib/i18n.svelte";
import type { PresentLink } from "$lib/present/presenters";

/**
 * Frame of a card in the chat (DESIGN.md §5.11): header with icon, object
 * name and "Open" action, then the body. Card components render their body
 * as children; without children the card shows the summary (fallback).
 */
interface Props {
  /** The object's name, shown in mono. */
  title: string;
  /** The agent's one-line summary, shown when there is no body. */
  summary: string;
  /** Header icon. */
  icon?: Component<IconComponentProps>;
  /** The object's page; omitted when there is none. */
  href?: string;
  /** Shows a loading indicator instead of the body. */
  loading?: boolean;
  /** The object is gone or not visible: muted summary, no "Open", parent link. */
  gone?: boolean;
  /** Linked when the object is gone (a run's workflow). */
  parent?: PresentLink;
  /** The card body. */
  children?: Snippet;
  /**
   * Keeps the body in the DOM (hidden) while loading or gone, for bodies
   * mounted into an element of their own (extension cards).
   */
  keepBody?: boolean;
}

let {
  title,
  summary,
  icon: Icon = CardsIcon,
  href,
  loading = false,
  gone = false,
  parent,
  children,
  keepBody = false,
}: Props = $props();
</script>

<Card class="w-full overflow-hidden">
  <div class="flex items-center gap-2 border-b px-4 py-1.5">
    <Icon class="w-4 h-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    <span class="flex-1 truncate font-mono text-sm font-medium" {title}>{title}</span>
    {#if href && !gone}
      <a
        {href}
        class="{buttonVariants({ variant: "ghost", size: "icon" })} size-9 shrink-0 text-muted-foreground"
        title={t("chat.present.open")}
      >
        <ArrowSquareOutIcon class="w-4 h-4" aria-hidden="true" />
        <span class="sr-only">{t("chat.present.open")}</span>
      </a>
    {/if}
  </div>
  <div class="px-4 py-3 text-sm">
    {#if loading}
      <LoadingIndicator />
    {:else if gone}
      <p class="text-muted-foreground">{summary}</p>
      <p class="mt-1 text-xs text-muted-foreground">
        {t("chat.present.gone")}
        {#if parent}
          · <a class="underline" href={parent.href}>{parent.label}</a>
        {/if}
      </p>
    {:else if children}
      {#if !keepBody}
        {@render children()}
      {/if}
    {:else}
      <p class="text-muted-foreground">{summary}</p>
    {/if}
    {#if keepBody && children}
      <div class={{ hidden: loading || gone }}>{@render children()}</div>
    {/if}
  </div>
</Card>
