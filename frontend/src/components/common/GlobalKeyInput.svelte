<script lang="ts">
import { Input } from "$lib/components/ui/input";
import { formatGlobalKey, GLOBAL_KEY_MAX_LENGTH } from "$shared/globalKeys";

/**
 * Key field of a global secret or variable: formats the key while the user
 * types, so that only valid keys can be entered.
 */
interface Props {
  id: string;
  /** The key. */
  value: string;
  placeholder?: string;
  disabled?: boolean;
}

let { id, value = $bindable(), placeholder, disabled = false }: Props = $props();

/** Formats the field and keeps the cursor behind the character it followed. */
function format(input: HTMLInputElement) {
  const raw = input.value;
  const key = formatGlobalKey(raw);
  if (key !== raw) {
    const cursor = formatGlobalKey(raw.slice(0, input.selectionStart ?? raw.length)).length;
    input.value = key;
    input.setSelectionRange(cursor, cursor);
  }
  value = key;
}

/** Pasted text often carries spaces around it; they must not become `_`. */
function onpaste(event: ClipboardEvent & { currentTarget: HTMLInputElement }) {
  const text = event.clipboardData?.getData("text");
  if (!text || text === text.trim()) return;
  event.preventDefault();
  const input = event.currentTarget;
  input.setRangeText(text.trim(), input.selectionStart ?? 0, input.selectionEnd ?? 0, "end");
  format(input);
}
</script>

<!-- Text from an input method (dead keys, phone keyboards) is formatted once it
     is complete: changing the field earlier would disturb the input method. -->
<Input
  {id}
  type="text"
  class="font-mono"
  autocomplete="off"
  autocapitalize="characters"
  spellcheck={false}
  maxlength={GLOBAL_KEY_MAX_LENGTH}
  {placeholder}
  {disabled}
  {value}
  oninput={(event) => {
    if (!(event as unknown as InputEvent).isComposing) format(event.currentTarget);
  }}
  oncompositionend={(event) => format(event.currentTarget)}
  {onpaste}
/>
