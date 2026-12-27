<!--
  Large editor dialog for a textarea (agent prompt, multi-line step fields,
  JSON views). Edits apply live through `oninput`, like the inline textarea;
  "Done" only closes the dialog. The dialog keeps its own copy of the text,
  taken when it opens, so a caller that normalizes the value (e.g. re-formats
  JSON) does not rewrite the text under the cursor. Template autocomplete is attached when a
  template context is given.

  The dialog is portaled to document.body so the fixed overlay escapes the
  floating step panel (which can sit inside the graph's transformed viewport).
  Escape is marked as handled so the page does not also close the panel or
  leave edit mode. When the dialog closes, the focus goes to the inline textarea
  it was opened for.
-->
<script lang="ts">
import { onMount, tick, untrack } from "svelte";
import { Button } from "$lib/components/ui/button";
import { Dialog } from "$lib/components/ui/dialog";
import { Textarea } from "$lib/components/ui/textarea";
import { t } from "$lib/i18n.svelte";
import type { OutputSchemas, SlugEdge } from "$lib/templates/templateScope";
import { variablePicker } from "$lib/templates/variablePicker.svelte";
import { portal } from "$lib/ui/portal";
import TemplateAutocomplete from "./TemplateAutocomplete.svelte";

/** Context for template autocomplete in the dialog. */
export interface ExpandedTemplateContext {
  steps: Array<{ slug: string; [key: string]: unknown }>;
  currentStepIndex: number;
  secretKeys: string[];
  variableKeys?: string[];
  outputSchemas?: OutputSchemas;
  edges?: SlugEdge[];
  /** Dotted path of the edited field within the step config. */
  fieldPath?: string;
}

interface Props {
  /** Dialog title (the field label). */
  title: string;
  /** Muted text below the title (e.g. the step slug). */
  description?: string;
  /** Text when the dialog opens. */
  value: string;
  /** Called on every edit with the new text. */
  oninput: (value: string) => void;
  /** Called when the dialog is dismissed or "Done" is clicked. */
  onClose: () => void;
  /** Maximum length; also shown as a counter in the footer. */
  maxlength?: number;
  placeholder?: string;
  /** Template autocomplete context; omit to disable autocomplete. */
  template?: ExpandedTemplateContext;
  /** When true, the text cannot be edited. */
  readonly?: boolean;
}

let { title, description, value, oninput, onClose, maxlength, placeholder, template, readonly }: Props = $props();

/** The button that opened the dialog (read before the dialog takes the focus). */
const opener = document.activeElement;

onMount(() => () => {
  // After the dialog is gone, and only if the focus went with it.
  tick().then(() => {
    if (document.activeElement === document.body) inlineField()?.focus({ preventScroll: true });
  });
});

/** The textarea closest to the opening button, or the button itself if there is none. */
function inlineField(): HTMLElement | null {
  if (!(opener instanceof HTMLButtonElement) || !opener.isConnected) return null;
  for (let el = opener.parentElement; el && el !== document.body; el = el.parentElement) {
    const field = el.querySelector("textarea");
    if (field) return field;
  }
  return opener;
}

let textareaEl = $state<HTMLTextAreaElement | null>(null);

/**
 * With the variable picker switched on, the dialog is shifted right on wider
 * screens so the picker (docked to its left) does not cover the text.
 */
let dialogClass = $derived(template && !readonly && variablePicker.open ? "max-w-4xl sm:ml-[296px]" : "max-w-4xl");

/** The edited text (initialized once from `value`). */
let text = $state(untrack(() => value));

/** Applies an edit locally and passes it on. */
function edit(next: string) {
  text = next;
  oninput(next);
}
</script>

<div
  {@attach portal}
  role="presentation"
  onkeydown={(e) => {
    if (e.key === "Escape") e.preventDefault();
  }}
>
  <Dialog open {title} {description} class={dialogClass} {onClose}>
    <!-- Single child of the dialog body: its space-y spacing would otherwise
         add a margin under the textarea while the autocomplete popup is open. -->
    <div>
      <Textarea
        bind:ref={textareaEl}
        aria-label={title}
        class="py-2 h-[60vh] font-mono resize-none"
        {maxlength}
        {placeholder}
        {readonly}
        spellcheck="false"
        value={text}
        oninput={(e) => edit(e.currentTarget.value)}
      />
      {#if template && !readonly}
        <TemplateAutocomplete targetElement={textareaEl} {...template} onChange={edit} />
      {/if}
    </div>
    {#snippet footer()}
      {#if maxlength !== undefined}
        <span class="mr-auto self-center text-xs text-muted-foreground">{text.length}/ {maxlength}</span>
      {/if}
      <Button size="sm" onclick={onClose}>{t("stepSidebar.done")}</Button>
    {/snippet}
  </Dialog>
</div>
