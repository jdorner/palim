<!--
  @component
  A webhook's receive URL as a chip with its copy action. The chip shows the
  path; the copy action copies the full URL.
-->
<script lang="ts">
import { t } from "$lib/i18n.svelte";
import CopyAction from "../common/CopyAction.svelte";

interface Props {
  /** The webhook's slug. */
  slug: string;
}

let { slug }: Props = $props();

const path = $derived(`/ext/webhooks/receive/${slug}`);
</script>

<code class="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs" title={path}>{path}</code>
<CopyAction value="{window.location.origin}{path}" label={t("webhooks.copyUrl")} />
