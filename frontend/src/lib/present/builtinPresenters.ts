/**
 * Renderers of the built-in chat card types (the backend registers them in
 * `src/extensions/core/workflows/presentTypes.ts`, `src/present/setupTypes.ts`,
 * `src/present/fileType.ts` and the scheduler and
 * webhooks extensions' `presentType.ts`). Imported for its side
 * effect by `PresentSegment.svelte`.
 *
 * @module
 */

import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import ClockIcon from "phosphor-svelte/lib/ClockIcon";
import FileIcon from "phosphor-svelte/lib/FileIcon";
import FlowArrowIcon from "phosphor-svelte/lib/FlowArrowIcon";
import KeyIcon from "phosphor-svelte/lib/KeyIcon";
import LinkIcon from "phosphor-svelte/lib/LinkIcon";
import PlayCircleIcon from "phosphor-svelte/lib/PlayCircleIcon";
import PlugsConnectedIcon from "phosphor-svelte/lib/PlugsConnectedIcon";
import RocketLaunchIcon from "phosphor-svelte/lib/RocketLaunchIcon";
import { registerPresenter } from "$lib/present/presenters";
import { parseRunRef, runHref, workflowHref } from "$lib/present/presentLinks";
import ConnectionCard from "../../components/present/ConnectionCard.svelte";
import FileCard from "../../components/present/FileCard.svelte";
import RunCard from "../../components/present/RunCard.svelte";
import RunFormCard from "../../components/present/RunFormCard.svelte";
import ScheduleCard from "../../components/present/ScheduleCard.svelte";
import SecretCard from "../../components/present/SecretCard.svelte";
import VariableCard from "../../components/present/VariableCard.svelte";
import WebhookCard from "../../components/present/WebhookCard.svelte";
import WorkflowCard from "../../components/present/WorkflowCard.svelte";

registerPresenter("workflow", {
  component: WorkflowCard,
  icon: FlowArrowIcon,
  href: (entry) => workflowHref(entry.ref),
});

registerPresenter("run", {
  component: RunCard,
  icon: PlayCircleIcon,
  href: (entry) => {
    const { workflowName, runId } = parseRunRef(entry.ref);
    return workflowName ? runHref(workflowName, runId) : undefined;
  },
});

registerPresenter("run-form", {
  component: RunFormCard,
  icon: RocketLaunchIcon,
  href: (entry) => workflowHref(entry.ref),
});

// Trigger cards. Schedules and webhooks are listed on their pages.
registerPresenter("schedule", { component: ScheduleCard, icon: ClockIcon, href: () => "#/schedules" });

registerPresenter("webhook", { component: WebhookCard, icon: LinkIcon, href: () => "#/webhooks" });

// Setup cards. Secrets and variables live in settings tabs without a page of
// their own, so their cards have no "Open" link.
registerPresenter("connection", {
  component: ConnectionCard,
  icon: PlugsConnectedIcon,
  href: () => "#/connections",
});

registerPresenter("secret", { component: SecretCard, icon: KeyIcon });

registerPresenter("variable", { component: VariableCard, icon: BracketsCurlyIcon });

// Files of the work directory have no page of their own; the card offers a download instead.
registerPresenter("file", { component: FileCard, icon: FileIcon });
