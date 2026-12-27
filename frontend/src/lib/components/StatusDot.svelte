<script lang="ts">
/**
 * A colored dot indicator for job/step status.
 * Gray = waiting/delayed/unknown, amber = waiting-signal, blue (pulsing) = active, green = completed,
 * red = failed (a lighter red in dark mode, where the theme's destructive color is too dark for a small dot).
 */
let {
  status,
  title = "",
  size = "sm",
  still = false,
}: {
  status: string;
  title?: string;
  size?: "sm" | "md";
  /** Suppresses the pulse of "active", e.g. when the dot only labels a count of zero. */
  still?: boolean;
} = $props();

/** Color per status; any other status is muted. */
const COLOR_CLASSES: Record<string, string> = {
  active: "bg-blue-500",
  "waiting-signal": "bg-amber-400",
  completed: "bg-green-500",
  failed: "bg-destructive dark:bg-red-500",
};

const sizeClass = $derived(size === "md" ? "w-2.5 h-2.5" : "w-2 h-2");
</script>

<span
  class={[
    sizeClass,
    "rounded-full shrink-0 inline-block",
    COLOR_CLASSES[status] ?? "bg-muted-foreground",
    { "animate-pulse": status === "active" && !still },
  ]}
  title={title || undefined}
></span>
