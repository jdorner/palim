<!--
@component
Chat markdown renderer built on Comark, rendering to native Svelte components
(no `{@html}`) with Rangi syntax highlighting and Mermaid diagrams. Shared by
every chat render site so plugin/component wiring lives in one place.
-->
<script lang="ts">
import mermaid from "@comark/plugin-beautiful-mermaid";
import rangi from "@comark/plugin-rangi";
import { Markdown } from "@comark/svelte";
import type { ComponentManifest } from "comark";
import { githubDark, githubLight } from "rangi/themes";
import { createMarkdownPlugins, MARKDOWN_PARSER_OPTIONS } from "$lib/ui/markdownPlugins";
import CodeBlock from "./CodeBlock.svelte";
import ProseLink from "./ProseLink.svelte";

interface Props {
  /** Raw markdown text to render. */
  content: string;
  /** Whether the content is still streaming in (enables auto-close + caret). */
  streaming?: boolean;
}

let { content, streaming = false }: Props = $props();

// `preStyles` gives the <pre> a base fg/bg so plain (uncolored) tokens stay
// readable in both themes; the { light, dark } pair drives the dark-mode CSS below.
const rangiPlugin = rangi({
  theme: { light: githubLight, dark: githubDark },
  preStyles: true,
});

// The shared list (no raw HTML, `security` last) plus this site's highlighting
// and Mermaid parsing; see markdownPlugins.ts.
const plugins = createMarkdownPlugins([rangiPlugin, mermaid()]);

// Prose overrides via Comark's `Prose{Tag}` convention:
// - `ProsePre` wraps Rangi's `<pre>` in CodeBlock (language label, copy button,
//   scroll body).
// - `ProseA` renders links so they open in a new tab instead of replacing
//   Palim's own tab.
const components = { ProsePre: CodeBlock, ProseA: ProseLink };

// Lazy-load the Mermaid renderer so `beautiful-mermaid` is code-split out of the
// chat page's initial chunk and only loaded when a diagram appears.
const componentsManifest: ComponentManifest = (name: string) => {
  if (name === "mermaid") {
    // The package root is only the light parser plugin; the renderer lives in
    // the `/svelte` entry, so this dynamic import is what pulls it in.
    return import("@comark/plugin-beautiful-mermaid/svelte").then((m) => m.Mermaid);
  }
  return undefined;
};
</script>

<div class="markdown chat-markdown">
  <Markdown value={content} options={MARKDOWN_PARSER_OPTIONS} {plugins} {components} {componentsManifest} {streaming} />
</div>

<style>
/* Never let wide content (code blocks) stretch the wrapper past its container;
   the code block scrolls internally instead. */
.chat-markdown {
  min-width: 0;
  max-width: 100%;
}

/*
 * Dark-mode code highlighting. The `shiki` class and `--shiki-*` variables come
 * from Rangi (it emits them for Shiki compatibility) — do NOT rename them even
 * though Shiki is not a dependency. Rangi puts light colors inline and dark
 * colors in `--shiki-dark*`; here we switch to the dark values under `html.dark`.
 * `!important` is needed to beat the inline light styles.
 */

:global(html.dark) .chat-markdown :global(pre.shiki) {
  /* biome-ignore lint/complexity/noImportantStyles: must beat Rangi's inline light-theme styles */
  background-color: var(--shiki-dark-bg) !important;
  /* biome-ignore lint/complexity/noImportantStyles: must beat Rangi's inline light-theme styles */
  color: var(--shiki-dark) !important;
}

:global(html.dark) .chat-markdown :global(pre.shiki span) {
  /* biome-ignore lint/complexity/noImportantStyles: must beat Rangi's inline light-theme token styles */
  color: var(--shiki-dark) !important;
}
</style>
