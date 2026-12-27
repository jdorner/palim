<!-- How the signed-in person is told about their tasks: channel, address, and a test. -->
<script lang="ts">
import { Button } from "@palim/ui";
import { onMount } from "svelte";
import { ApiError, request } from "$app/api";
import { t } from "$app/i18n.svelte";
import { NativeSelect } from "$lib/components/ui/native-select";
import { NOTIFY_CHANNEL_OFF, type PortalNotificationSettings } from "$shared/portal";

const PATH = "/api/portal/notifications";

let settings = $state<PortalNotificationSettings | null>(null);
let error = $state<string | null>(null);
let testing = $state(false);
let testSent = $state(false);

const choice = $derived(settings?.channel ?? "");
const reachable = $derived(settings?.channels.some((channel) => channel.reachable) ?? false);

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

onMount(async () => {
  try {
    settings = await request<PortalNotificationSettings>(PATH);
  } catch {
    // Only this section stays hidden; the rest of the page works without it.
  }
});

async function choose(select: HTMLSelectElement) {
  error = null;
  testSent = false;
  try {
    settings = await request<PortalNotificationSettings>(PATH, {
      method: "PUT",
      body: { channel: select.value || null },
    });
  } catch (err) {
    select.value = choice;
    error = t("settings.saveFailed", { message: messageOf(err) });
  }
}

async function sendTest() {
  error = null;
  testSent = false;
  testing = true;
  try {
    await request(`${PATH}/test`, { method: "POST" });
    testSent = true;
  } catch (err) {
    error =
      err instanceof ApiError && err.status === 429
        ? t("settings.notifications.testTooSoon")
        : t("settings.notifications.testFailed", { message: messageOf(err) });
  } finally {
    testing = false;
  }
}
</script>

{#if settings}
  <div class="space-y-1">
    <label class="text-xs font-medium text-muted-foreground" for="settings-notifications">
      {t("settings.notifications.title")}
    </label>
    {#if settings.channels.length === 0}
      <p class="text-sm text-muted-foreground">{t("settings.notifications.none")}</p>
    {:else}
      <NativeSelect
        id="settings-notifications"
        value={choice}
        onchange={(e) => choose(e.currentTarget)}
        size="lg"
        aria-describedby="settings-notifications-hint"
      >
        <option value="">{t("settings.notifications.default")}</option>
        {#each settings.channels as channel (channel.id)}
          <option value={channel.id} disabled={!channel.reachable}>
            {channel.reachable ? channel.label : t("settings.notifications.unreachable", { label: channel.label })}
          </option>
        {/each}
        <option value={NOTIFY_CHANNEL_OFF}>{t("settings.notifications.off")}</option>
      </NativeSelect>
      <p id="settings-notifications-hint" class="text-xs text-muted-foreground">
        {#if !reachable}
          {t("settings.notifications.unreachableHint")}
        {:else if settings.email && choice !== NOTIFY_CHANNEL_OFF}
          {t("settings.notifications.email", { email: settings.email })}
        {/if}
      </p>
      {#if reachable && choice !== NOTIFY_CHANNEL_OFF}
        <div class="flex items-center gap-2 pt-1">
          <Button variant="outline" size="sm" disabled={testing} onclick={sendTest}>
            {testing ? t("settings.notifications.testing") : t("settings.notifications.test")}
          </Button>
          {#if testSent}
            <span class="text-xs text-muted-foreground" role="status">{t("settings.notifications.testSent")}</span>
          {/if}
        </div>
      {/if}
    {/if}
    {#if error}
      <p class="text-sm text-destructive" role="alert">{error}</p>
    {/if}
  </div>
{/if}
