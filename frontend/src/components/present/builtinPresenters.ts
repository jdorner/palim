/**
 * Renderers of the built-in chat card types (the backend registers them in
 * `src/extensions/core/workflows/presentTypes.ts`). Imported for its side
 * effect by `PresentSegment.svelte`.
 *
 * @module
 */

import FlowArrowIcon from "phosphor-svelte/lib/FlowArrowIcon";
import PlayCircleIcon from "phosphor-svelte/lib/PlayCircleIcon";
import { registerPresenter } from "$lib/presenters";
import { parseRunRef, runHref, workflowHref } from "$lib/presentLinks";
import RunCard from "./RunCard.svelte";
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
