<!--
  @component
  Pans the workflow graph to a node on request (e.g. after a warning opened its
  step), keeping the zoom. With `roomBelow` the node sits near the top, so the
  floating detail panel anchored beneath it fits into view. A request made
  before the graph's first fit (e.g. on page load) waits for it, or the fit
  would undo the pan. Renders nothing; must be placed inside `SvelteFlow`.
-->
<script lang="ts">
import { useSvelteFlow, useSvelteFlowStore } from "@xyflow/svelte";
import { untrack } from "svelte";

interface Props {
  /** The node to pan to; each new object is a new request. */
  request: { nodeId: string } | null;
  /** Leave room for a panel beneath the node instead of centering it. */
  roomBelow?: boolean;
  /** Whether the graph's initial fit is done; requests wait until then. */
  ready?: boolean;
}

let { request, roomBelow = false, ready = true }: Props = $props();

const { getInternalNode, getZoom, setCenter } = useSvelteFlow();
const store = useSvelteFlowStore();

/** Duration of the pan to the node. */
const REVEAL_MS = 80;

/** Distance of the node's center from the top of the view with `roomBelow`, as a share of its height. */
const TOP_SHARE = 0.15;

/** The last request carried out, so each one pans once. */
let handled: { nodeId: string } | null = null;

// Runs only for a new request (or once the graph is ready for a waiting one):
// the viewport and node positions are read untracked, or every manual pan or
// zoom would pan back to the node.
$effect(() => {
  const current = request;
  if (!current || !ready || current === handled) return;
  handled = current;
  untrack(() => reveal(current.nodeId));
});

/**
 * Pans to a node, keeping the zoom.
 *
 * @param nodeId - The node to show
 */
function reveal(nodeId: string) {
  const node = getInternalNode(nodeId);
  if (!node) return;
  const zoom = getZoom();
  const { x, y } = node.internals.positionAbsolute;
  const width = node.measured.width ?? 0;
  const height = node.measured.height ?? 0;
  const centerY = y + height / 2;
  // setCenter puts the point in the middle of the view; shift it down so the
  // node ends up at TOP_SHARE of the view's height.
  const shift = roomBelow ? (store.height * (0.5 - TOP_SHARE)) / zoom : 0;
  void setCenter(x + width / 2, centerY + shift, { zoom, duration: REVEAL_MS });
}
</script>
