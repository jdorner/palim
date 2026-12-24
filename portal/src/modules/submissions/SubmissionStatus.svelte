<!-- The status of a submission as a badge. -->
<script lang="ts">
import { Badge } from "@palim/ui";
import { t } from "$app/i18n.svelte";
import type { PortalSubmissionStatus } from "$shared/portal";

let { status }: { status: PortalSubmissionStatus } = $props();

const VARIANTS = {
  running: "secondary",
  waiting_for_you: "default",
  in_review: "secondary",
  done: "outline",
  failed: "destructive",
} as const;
</script>

<Badge variant={VARIANTS[status]} class="shrink-0 px-1.5 py-0">{t(`submissions.status.${status}`)}</Badge>
