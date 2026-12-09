/**
 * Renderers of the built-in chat card types (the backend registers them in
 * `src/extensions/core/workflows/presentTypes.ts` and `src/present/setupTypes.ts`). Imported for its side
 * effect by `PresentSegment.svelte`.
 *
 * @module
 */

import BracketsCurlyIcon from "phosphor-svelte/lib/BracketsCurlyIcon";
import FlowArrowIcon from "phosphor-svelte/lib/FlowArrowIcon";
import KeyIcon from "phosphor-svelte/lib/KeyIcon";
import PlayCircleIcon from "phosphor-svelte/lib/PlayCircleIcon";
import PlugsConnectedIcon from "phosphor-svelte/lib/PlugsConnectedIcon";
import { registerPresenter } from "$lib/presenters";
import { parseRunRef, runHref, workflowHref } from "$lib/presentLinks";
import ConnectionCard from "./ConnectionCard.svelte";
import RunCard from "./RunCard.svelte";
import SecretCard from "./SecretCard.svelte";
import VariableCard from "./VariableCard.svelte";
import WorkflowCard from "./WorkflowCard.svelte";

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

// Setup cards. Secrets and variables live in settings tabs without a page of
// their own, so their cards have no "Open" link.
registerPresenter("connection", {
  component: ConnectionCard,
  icon: PlugsConnectedIcon,
  href: () => "#/connections",
});

registerPresenter("secret", { component: SecretCard, icon: KeyIcon });

registerPresenter("variable", { component: VariableCard, icon: BracketsCurlyIcon });
