<!--
  @component
  Status of a connection as a badge; the last error or the missing scopes are
  its tooltip.
-->
<script lang="ts">
import { Badge } from "$lib/components/ui/badge";
import { t } from "$lib/i18n.svelte";
import type { ConnectionInfo, ConnectionStatus } from "../../../shared/connections";

interface Props {
  /** The connection. */
  connection: ConnectionInfo;
}

let { connection }: Props = $props();

const STATUS_VARIANT: Record<ConnectionStatus, "success" | "destructive" | "outline" | "warning-outline"> = {
  ok: "success",
  error: "destructive",
  untested: "outline",
  needs_reauth: "warning-outline",
  missing_scopes: "warning-outline",
};

const missing = $derived(connection.oauth?.missingScopes ?? []);
</script>

<Badge
  variant={STATUS_VARIANT[connection.status]}
  title={connection.lastError ??
    (missing.length > 0 ? t("connections.missingScopes", { scopes: missing.join(" ") }) : undefined)}
>
  {t(`connections.status.${connection.status}`)}
</Badge>
