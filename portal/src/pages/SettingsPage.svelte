<!-- Account settings: language, appearance, notifications, sign-out. -->
<script lang="ts">
import { Button } from "@palim/ui";
import SignOutIcon from "phosphor-svelte/lib/SignOutIcon";
import { session } from "$app/auth.svelte";
import { t } from "$app/i18n.svelte";
import { NativeSelect } from "$lib/components/ui/native-select";
import { isLocale, LOCALE_NAMES, SUPPORTED_LOCALES } from "$shared/i18n";
import NotificationSettings from "./NotificationSettings.svelte";

type Theme = "system" | "light" | "dark";

let error = $state<string | null>(null);
let theme = $state<Theme>(readTheme());
let locale = $state<string>(isLocale(session.user?.locale) ? (session.user?.locale ?? "") : "");

function readTheme(): Theme {
  try {
    const stored = localStorage.getItem("theme");
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function applyTheme(next: Theme) {
  theme = next;
  try {
    if (next === "system") localStorage.removeItem("theme");
    else localStorage.setItem("theme", next);
  } catch {
    // Not persisted; still applied below.
  }
  const dark = next === "dark" || (next === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}

async function changeLocale(next: string) {
  error = null;
  const previous = locale;
  locale = next;
  try {
    await session.setLocale(next || null);
  } catch (err) {
    locale = previous;
    error = t("settings.saveFailed", { message: err instanceof Error ? err.message : String(err) });
  }
}
</script>

<div class="space-y-6">
  <h2 class="text-xl font-semibold">{t("settings.title")}</h2>
  <p class="text-sm text-muted-foreground">{t("settings.account", { username: session.user?.username ?? "" })}</p>

  <div class="space-y-1">
    <label class="text-xs font-medium text-muted-foreground" for="settings-locale">{t("settings.language")}</label>
    <NativeSelect id="settings-locale" value={locale} onchange={(e) => changeLocale(e.currentTarget.value)} size="lg">
      <option value="">{t("settings.browserDefault")}</option>
      {#each SUPPORTED_LOCALES as option (option)}
        <option value={option}>{LOCALE_NAMES[option]}</option>
      {/each}
    </NativeSelect>
  </div>

  <div class="space-y-1">
    <label class="text-xs font-medium text-muted-foreground" for="settings-theme">{t("settings.theme")}</label>
    <NativeSelect
      id="settings-theme"
      value={theme}
      onchange={(e) => applyTheme(e.currentTarget.value as Theme)}
      size="lg"
    >
      <option value="system">{t("settings.themeSystem")}</option>
      <option value="light">{t("settings.themeLight")}</option>
      <option value="dark">{t("settings.themeDark")}</option>
    </NativeSelect>
  </div>

  {#if session.canUseTasks}
    <NotificationSettings />
  {/if}

  {#if error}
    <p class="text-sm text-destructive" role="alert">{error}</p>
  {/if}

  <Button variant="outline" onclick={() => session.logout()}>
    <SignOutIcon size={16} class="mr-1.5" aria-hidden="true" />
    {t("settings.logout")}
  </Button>
</div>
