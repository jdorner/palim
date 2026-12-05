<script lang="ts">
import { t } from "$lib/i18n.svelte";

let { connected }: { connected: boolean } = $props();
</script>

<div
  class="connection-status h-10 px-4 max-sm:w-10 max-sm:justify-center max-sm:px-0"
  title={connected ? t("connection.connected") : t("connection.disconnected")}
>
  <div class="status-indicator shrink-0 {connected ? "connected" : "disconnected"}"></div>
  <span class="status-text max-sm:sr-only">
    {connected ? t("connection.connected") : t("connection.disconnected")}
  </span>
</div>

<style>
.connection-status {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border-radius: 0.375rem;
  background-color: hsl(var(--muted));
}

.status-indicator {
  width: 0.75rem;
  height: 0.75rem;
  border-radius: 50%;
  transition: background-color 0.3s ease;
}

.status-indicator.connected {
  background-color: hsl(142, 76%, 36%);
  box-shadow: 0 0 0 2px hsla(142, 76%, 36%, 0.2);
}

.status-indicator.disconnected {
  background-color: hsl(0, 84%, 60%);
  box-shadow: 0 0 0 2px hsla(0, 84%, 60%, 0.2);
}

.status-text {
  font-size: 0.875rem;
  font-weight: 500;
  color: hsl(var(--foreground));
}
</style>
