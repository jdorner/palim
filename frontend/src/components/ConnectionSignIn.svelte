<!--
  @component
  OAuth2 sign-in of a connection. Starts the sign-in and, depending on the
  grant, shows a link to the provider's sign-in page (with a field to paste the
  address the provider sent the browser to, when its redirect cannot reach
  Palim) or a code to enter at the provider. Polls the sign-in until it is
  complete. App-only sign-ins (client credentials) finish right away.
-->
<script lang="ts">
import ArrowSquareOutIcon from "phosphor-svelte/lib/ArrowSquareOutIcon";
import CopyIcon from "phosphor-svelte/lib/CopyIcon";
import { onDestroy, untrack } from "svelte";
import { authFetch } from "$lib/auth";
import { Button } from "$lib/components/ui/button";
import { buttonVariants } from "$lib/components/ui/button/button.svelte";
import { Card, CardContent, CardHeader } from "$lib/components/ui/card";
import { t } from "$lib/i18n.svelte";
import type { ConnectionInfo } from "../../../shared/connections";

/** Result of a finished sign-in. */
export interface SignInResult {
  status: "complete";
  name: string;
  account?: string;
  missingScopes: string[];
}

interface Props {
  /** The connection to sign in. */
  connection: ConnectionInfo;
  /** Also ask again for the scopes granted before (extend the permission). */
  extend?: boolean;
  /** Called when the sign-in is complete. */
  onDone: (result: SignInResult) => void;
  /** Called when the panel is closed without a sign-in. */
  onCancel: () => void;
}

let { connection, extend = false, onDone, onCancel }: Props = $props();

/** A failed sign-in. */
type SignInError = { status: "error"; error?: string };

/** A status answer: finished, failed, or still pending. */
type SignInStatus = SignInResult | SignInError | { status: "pending" };

type Start =
  | { kind: "redirect"; state: string; authUrl: string; redirectUri: string }
  | { kind: "device"; state: string; userCode: string; verificationUri: string; expiresIn: number; interval: number }
  | { kind: "complete"; result: SignInResult | SignInError };

let start = $state<Start | null>(null);
let error = $state<string | null>(null);
let pasted = $state("");
let busy = $state(false);
let copied = $state(false);
let timer: ReturnType<typeof setInterval> | undefined;

/**
 * Handles a status answer: finishes on `complete`, shows an `error`.
 *
 * @param data - The status (or a start's `complete` result)
 * @returns True when the sign-in is over
 */
function handleStatus(data: SignInStatus): boolean {
  if (data.status === "complete") {
    stopPolling();
    onDone(data);
    return true;
  }
  if (data.status === "error") {
    stopPolling();
    error = data.error ?? t("connections.signIn.failed");
    return true;
  }
  return false;
}

/** Stops polling the sign-in status. */
function stopPolling() {
  if (timer) clearInterval(timer);
  timer = undefined;
}

/**
 * Polls the sign-in's status.
 *
 * @param state - The sign-in's nonce
 * @param seconds - Polling interval
 */
function poll(state: string, seconds: number) {
  stopPolling();
  timer = setInterval(async () => {
    try {
      const res = await authFetch(`/api/connection-oauth/status?state=${encodeURIComponent(state)}`);
      if (res.ok) handleStatus(await res.json());
    } catch {
      // Keep polling; a network hiccup is not the end of the sign-in.
    }
  }, seconds * 1000);
}

/** Starts (or restarts) the sign-in. */
async function begin() {
  error = null;
  start = null;
  pasted = "";
  busy = true;
  try {
    const res = await authFetch("/api/connection-oauth/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: connection.name, extend }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      error = data.error ?? `HTTP ${res.status}`;
      return;
    }
    start = data as Start;
    if (start.kind === "complete") handleStatus(start.result);
    else if (start.kind === "redirect") poll(start.state, 2);
    else poll(start.state, Math.max(start.interval, 2));
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    busy = false;
  }
}

/** Finishes the sign-in with the pasted address. */
async function completeFromPaste() {
  if (!pasted.trim()) return;
  busy = true;
  try {
    const res = await authFetch("/api/connection-oauth/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirectedUrl: pasted.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) error = data.error ?? `HTTP ${res.status}`;
    else handleStatus(data);
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  } finally {
    busy = false;
  }
}

/**
 * Copies the device code.
 *
 * @param code - The code
 */
async function copyCode(code: string) {
  await navigator.clipboard.writeText(code);
  copied = true;
  setTimeout(() => (copied = false), 1500);
}

$effect(() => {
  untrack(() => begin());
});

onDestroy(stopPolling);
</script>

<Card class="bg-accent">
  <CardHeader class="pb-2">
    <span class="text-sm font-medium">
      {extend
        ? t("connections.signIn.extendTitle", { name: connection.name })
        : t("connections.signIn.title", { name: connection.name })}
    </span>
  </CardHeader>
  <CardContent class="space-y-3 text-sm">
    {#if busy && !start}
      <p class="text-muted-foreground">{t("connections.signIn.starting")}</p>
    {:else if start?.kind === "redirect"}
      <p>{t("connections.signIn.redirectIntro")}</p>
      <a href={start.authUrl} target="_blank" rel="noopener noreferrer" class="{buttonVariants({ size: "sm" })} w-fit">
        <ArrowSquareOutIcon size={14} class="mr-1.5" aria-hidden="true" />
        {t("connections.signIn.open")}
      </a>
      <p class="text-xs text-muted-foreground">{t("connections.signIn.waiting")}</p>
      <div class="space-y-1">
        <label for="connection-signin-paste" class="text-xs font-medium text-muted-foreground">
          {t("connections.signIn.pasteLabel")}
        </label>
        <div class="flex gap-2">
          <input
            id="connection-signin-paste"
            type="text"
            bind:value={pasted}
            placeholder={start.redirectUri}
            class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm"
          >
          <Button size="sm" variant="outline" disabled={busy || !pasted.trim()} onclick={completeFromPaste}>
            {t("connections.signIn.finish")}
          </Button>
        </div>
        <p class="text-xs text-muted-foreground">{t("connections.signIn.pasteHint")}</p>
      </div>
    {:else if start?.kind === "device"}
      <p>{t("connections.signIn.deviceIntro")}</p>
      <div class="flex items-center gap-2">
        <code class="rounded-md border border-border bg-background px-3 py-1.5 text-lg font-semibold tracking-widest">
          {start.userCode}
        </code>
        <Button
          size="icon"
          variant="ghost"
          class="size-9"
          title={copied ? t("connections.signIn.copied") : t("connections.signIn.copy")}
          aria-label={t("connections.signIn.copy")}
          onclick={() => start?.kind === "device" && copyCode(start.userCode)}
        >
          <CopyIcon size={16} aria-hidden="true" />
        </Button>
      </div>
      <a
        href={start.verificationUri}
        target="_blank"
        rel="noopener noreferrer"
        class="{buttonVariants({ size: "sm" })} w-fit"
      >
        <ArrowSquareOutIcon size={14} class="mr-1.5" aria-hidden="true" />
        {t("connections.signIn.openDevice")}
      </a>
      <p class="text-xs text-muted-foreground">{t("connections.signIn.waiting")}</p>
    {/if}

    {#if error}
      <p class="font-bold text-destructive">{error}</p>
    {/if}
    <hr>
    <div class="flex gap-2">
      {#if error}
        <Button size="sm" disabled={busy} onclick={begin}>{t("connections.signIn.retry")}</Button>
      {/if}
      <Button size="sm" variant="outline" onclick={onCancel}>{t("common.cancel")}</Button>
    </div>
  </CardContent>
</Card>
