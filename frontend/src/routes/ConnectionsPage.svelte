<!--
  @component
  Connections page: lists every connection with its type, status and last
  test, and lets users with `secrets:write` add, edit, test, and delete them,
  and sign in OAuth2 connections (or extend their permission). The OAuth2
  callback sends the browser back here with the result in the query.
-->
<script lang="ts">
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlugsConnectedIcon from "phosphor-svelte/lib/PlugsConnectedIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import PulseIcon from "phosphor-svelte/lib/PulseIcon";
import ShieldPlusIcon from "phosphor-svelte/lib/ShieldPlusIcon";
import SignInIcon from "phosphor-svelte/lib/SignInIcon";
import { untrack } from "svelte";
import { authFetch } from "$lib/auth";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import NotificationBanner from "$lib/components/NotificationBanner.svelte";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { connectionTypeLabel } from "$lib/connectionText";
import { t } from "$lib/i18n.svelte";
import { resolveIcon } from "$lib/iconRegistry";
import { identity } from "$lib/identity.svelte";
import { formatTimestamp } from "$lib/utils";
import type { ConnectionInfo, ConnectionStatus, ConnectionTypeInfo } from "../../../shared/connections";
import ConnectionForm from "../components/ConnectionForm.svelte";
import ConnectionSignIn, { type SignInResult } from "../components/ConnectionSignIn.svelte";
import DeleteButton from "../components/DeleteButton.svelte";
import IconAction from "../components/IconAction.svelte";

let connections = $state<ConnectionInfo[]>([]);
let types = $state<ConnectionTypeInfo[]>([]);
let vaultAvailable = $state(true);
let loading = $state(true);
let error = $state<string | null>(null);
let notification = $state<string | null>(null);
/** `"new"` while creating, a connection name while editing, null otherwise. */
let editing = $state<string | null>(null);
let testing = $state<string | null>(null);
/** The connection being signed in, and whether the sign-in extends its permission. */
let signingIn = $state<{ name: string; extend: boolean } | null>(null);
let notificationVariant = $state<"accent" | "success" | "error">("accent");

/** Whether the user may change connections (their access data lives in the secret vault). */
let canWrite = $derived(identity.can("manage", "Secret"));
let editedConnection = $derived(
  editing && editing !== "new" ? (connections.find((c) => c.name === editing) ?? null) : null,
);

const STATUS_VARIANT: Record<ConnectionStatus, "success" | "destructive" | "outline" | "warning-outline"> = {
  ok: "success",
  error: "destructive",
  untested: "outline",
  needs_reauth: "warning-outline",
  missing_scopes: "warning-outline",
};

let signingInConnection = $derived(signingIn ? (connections.find((c) => c.name === signingIn?.name) ?? null) : null);

/**
 * Whether a connection signs in a user with OAuth2 (and so can be signed in here).
 *
 * @param connection - The connection
 * @returns True for an OAuth2 sign-in with a user
 */
function canSignIn(connection: ConnectionInfo): boolean {
  return connection.oauth !== undefined && connection.oauth.grant !== "clientCredentials" && connection.typeAvailable;
}

/**
 * Shows a message above the list.
 *
 * @param message - The message
 * @param variant - Its look
 */
function notify(message: string, variant: "accent" | "success" | "error" = "accent") {
  notificationVariant = variant;
  notification = message;
}

/** Loads the connections and the available types. */
async function load() {
  try {
    const [connectionsRes, typesRes] = await Promise.all([
      authFetch("/api/connections"),
      authFetch("/api/connection-types"),
    ]);
    if (!connectionsRes.ok) throw new Error(`HTTP ${connectionsRes.status}`);
    if (!typesRes.ok) throw new Error(`HTTP ${typesRes.status}`);
    const data = await connectionsRes.json();
    connections = data.connections;
    vaultAvailable = data.vaultAvailable;
    types = (await typesRes.json()).types;
    error = null;
  } catch (err) {
    error = t("connections.loadFailed", { error: err instanceof Error ? err.message : String(err) });
  } finally {
    loading = false;
  }
}

/**
 * The connection type of a connection.
 *
 * @param connection - The connection
 * @returns The type, or undefined when it is not available
 */
function typeOf(connection: ConnectionInfo): ConnectionTypeInfo | undefined {
  return types.find((type) => type.type === connection.type);
}

/**
 * Tests a connection and shows the result.
 *
 * @param connection - The connection to test
 */
async function test(connection: ConnectionInfo) {
  testing = connection.name;
  notification = null;
  try {
    const res = await authFetch(`/api/connections/${encodeURIComponent(connection.name)}/test`, { method: "POST" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    if (data.result.ok) notify(t("connections.testOk", { name: connection.name, message: data.result.message ?? "" }));
    else notify(t("connections.testFailed", { name: connection.name, message: data.result.message ?? "" }), "error");
    await load();
  } catch (err) {
    notify(
      t("connections.testFailed", { name: connection.name, message: err instanceof Error ? err.message : String(err) }),
      "error",
    );
  } finally {
    testing = null;
  }
}

/**
 * Closes the form and reloads after a save.
 *
 * @param saved - The saved connection
 */
async function handleSaved(saved: ConnectionInfo) {
  notify(t("connections.saved", { name: saved.name }));
  editing = null;
  await load();
  // A new or changed OAuth2 connection without tokens goes straight to the sign-in.
  if (canSignIn(saved) && !saved.oauth?.signedIn) signingIn = { name: saved.name, extend: false };
}

/**
 * Closes the sign-in and reloads after it finished.
 *
 * @param result - The sign-in result
 */
async function handleSignedIn(result: SignInResult) {
  signingIn = null;
  showSignInResult(result.name, result.missingScopes.length > 0 ? "missing_scopes" : "ok", result.account);
  await load();
}

/**
 * Shows the result of a sign-in.
 *
 * @param name - Connection name
 * @param outcome - `ok`, `missing_scopes`, or `error`
 * @param detail - The account (ok) or the error message (error)
 */
function showSignInResult(name: string, outcome: string, detail?: string) {
  if (outcome === "ok") {
    notify(
      detail ? t("connections.signIn.doneAs", { name, account: detail }) : t("connections.signIn.done", { name }),
      "success",
    );
  } else if (outcome === "missing_scopes") {
    notify(t("connections.signIn.doneMissing", { name }), "error");
  } else {
    notify(t("connections.signIn.failedWith", { message: detail ?? "" }), "error");
  }
}

// The OAuth2 callback returns here with ?signIn=ok|missing_scopes|error before
// the hash; show the result once and drop the query from the address.
$effect(() => {
  const query = new URLSearchParams(window.location.search);
  const outcome = query.get("signIn");
  if (!outcome) return;
  untrack(() => {
    showSignInResult(query.get("connection") ?? "", outcome, query.get("message") ?? undefined);
    history.replaceState(history.state, "", `${window.location.pathname}${window.location.hash}`);
  });
});

/**
 * Reloads after a deletion (the DELETE itself is sent by DeleteButton).
 *
 * @param name - The deleted connection
 */
async function handleDeleted(name: string) {
  if (editing === name) editing = null;
  await load();
}

$effect(() => {
  load();
});
</script>

{#snippet typeCell(connection: ConnectionInfo)}
  {@const type = typeOf(connection)}
  {@const Icon = type?.icon ? resolveIcon(type.icon) : null}
  <span class="inline-flex items-center gap-1.5">
    {#if Icon}
      <Icon class="w-4 h-4 text-muted-foreground" aria-hidden="true" />
    {:else}
      <PlugsConnectedIcon class="w-4 h-4 text-muted-foreground" aria-hidden="true" />
    {/if}
    {#if type}
      {connectionTypeLabel(type)}
    {:else}
      <span class="text-destructive">{t("connections.typeUnavailable", { type: connection.type })}</span>
    {/if}
  </span>
{/snippet}

{#snippet statusBadge(connection: ConnectionInfo)}
  {@const missing = connection.oauth?.missingScopes ?? []}
  <Badge
    variant={STATUS_VARIANT[connection.status]}
    title={connection.lastError ??
      (missing.length > 0 ? t("connections.missingScopes", { scopes: missing.join(" ") }) : undefined)}
  >
    {t(`connections.status.${connection.status}`)}
  </Badge>
{/snippet}

{#snippet details(connection: ConnectionInfo)}
  {#if connection.description}
    <p class="text-xs text-muted-foreground mt-0.5">{connection.description}</p>
  {/if}
  {#if connection.oauth?.account}
    <p class="text-xs text-muted-foreground mt-0.5">
      {t("connections.signedInAs", { account: connection.oauth.account })}
    </p>
  {/if}
  {#if (connection.oauth?.missingScopes.length ?? 0) > 0}
    <p class="text-xs text-yellow-600 dark:text-yellow-400 mt-0.5">
      {t("connections.missingScopes", { scopes: connection.oauth?.missingScopes.join(" ") ?? "" })}
    </p>
  {/if}
{/snippet}

{#snippet actions(connection: ConnectionInfo)}
  {#if canWrite}
    {#if canSignIn(connection)}
      <IconAction
        label={connection.oauth?.signedIn ? t("connections.signIn.again") : t("connections.signIn.action")}
        icon={SignInIcon}
        onclick={() => (signingIn = { name: connection.name, extend: false })}
      />
      {#if (connection.oauth?.missingScopes.length ?? 0) > 0}
        <IconAction
          label={t("connections.signIn.extend")}
          icon={ShieldPlusIcon}
          onclick={() => (signingIn = { name: connection.name, extend: true })}
        />
      {/if}
    {/if}
    {#if typeOf(connection)?.testable}
      <IconAction
        label={t("connections.test")}
        icon={PulseIcon}
        iconClass={testing === connection.name ? "animate-pulse" : ""}
        disabled={testing === connection.name}
        onclick={() => test(connection)}
      />
    {/if}
    <IconAction label={t("common.edit")} icon={PencilSimpleIcon} onclick={() => (editing = connection.name)} />
    <DeleteButton
      url="/api/connections/{encodeURIComponent(connection.name)}?confirm=true"
      confirmTitle={t("connections.deleteTitle")}
      confirmMessage={t("connections.deleteConfirm", { name: connection.name })}
      iconOnly
      onDeleted={() => handleDeleted(connection.name)}
    />
  {/if}
{/snippet}

<div class="space-y-4">
  {#if canWrite}
    <div class="flex items-center gap-2">
      <Button size="sm" onclick={() => (editing = editing === "new" ? null : "new")}>
        {#if editing !== "new"}
          <PlusIcon size={14} class="mr-1.5" aria-hidden="true" />
        {/if}
        {editing === "new" ? t("common.cancel") : t("connections.add")}
      </Button>
    </div>
  {/if}

  <p class="text-sm text-muted-foreground">{t("connections.intro")}</p>

  {#if !vaultAvailable}
    <div class="error-card">
      <p class="error-card-message">{t("connections.vaultUnavailable")}</p>
    </div>
  {/if}

  <NotificationBanner bind:message={notification} variant={notificationVariant} />

  {#if error}
    <div class="error-card">
      <p class="error-card-message">{error}</p>
    </div>
  {/if}

  {#if signingInConnection && signingIn}
    {#key `${signingIn.name}:${signingIn.extend}`}
      <ConnectionSignIn
        connection={signingInConnection}
        extend={signingIn.extend}
        onDone={handleSignedIn}
        onCancel={() => (signingIn = null)}
      />
    {/key}
  {/if}

  {#if editing === "new"}
    <ConnectionForm {types} connection={null} onSaved={handleSaved} onCancel={() => (editing = null)} />
  {:else if editedConnection}
    {#key editedConnection.name}
      <ConnectionForm {types} connection={editedConnection} onSaved={handleSaved} onCancel={() => (editing = null)} />
    {/key}
  {/if}

  {#if loading}
    <LoadingIndicator />
  {:else if connections.length === 0 && editing === null}
    <p class="text-sm text-muted-foreground">{t("connections.empty")}</p>
  {:else if connections.length > 0}
    <!-- Mobile & Tablet: Card layout -->
    <div class="responsive-cards">
      {#each connections as connection (connection.name)}
        <div class="rounded-md border border-border p-4 space-y-3 {editing === connection.name ? "bg-accent" : ""}">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0 flex-1">
              <span class="font-medium block">{connection.name}</span>
              {@render details(connection)}
              {#if connection.lastError}
                <p class="text-xs text-destructive mt-0.5 line-clamp-2">{connection.lastError}</p>
              {/if}
            </div>
            {@render statusBadge(connection)}
          </div>
          <div class="text-sm text-muted-foreground">{@render typeCell(connection)}</div>
          <div class="text-sm text-muted-foreground">
            {t("connections.lastTested", { time: formatTimestamp(connection.lastTestedAt) })}
          </div>
          {#if canWrite}
            <hr>
            <div class="flex flex-wrap items-center gap-2">{@render actions(connection)}</div>
          {/if}
        </div>
      {/each}
    </div>

    <!-- Desktop: Table layout -->
    <div class="responsive-table rounded-md border border-border">
      <Table>
        <TableHeader class="bg-muted/30">
          <TableRow>
            <TableHead>{t("common.name")}</TableHead>
            <TableHead>{t("connections.type")}</TableHead>
            <TableHead>{t("connections.colStatus")}</TableHead>
            <TableHead>{t("connections.colLastTested")}</TableHead>
            {#if canWrite}
              <TableHead class="text-center">{t("common.actions")}</TableHead>
            {/if}
          </TableRow>
        </TableHeader>
        <TableBody>
          {#each connections as connection (connection.name)}
            <TableRow class={editing === connection.name ? "bg-accent" : ""}>
              <TableCell>
                <span class="font-medium">{connection.name}</span>
                {@render details(connection)}
                {#if connection.lastError}
                  <p class="text-xs text-destructive mt-0.5">{connection.lastError}</p>
                {/if}
              </TableCell>
              <TableCell class="text-sm">{@render typeCell(connection)}</TableCell>
              <TableCell>{@render statusBadge(connection)}</TableCell>
              <TableCell class="text-sm text-muted-foreground">{formatTimestamp(connection.lastTestedAt)}</TableCell>
              {#if canWrite}
                <TableCell class="text-right w-1">
                  <div class="inline-flex items-center justify-end gap-1 flex-nowrap">
                    {@render actions(connection)}
                  </div>
                </TableCell>
              {/if}
            </TableRow>
          {/each}
        </TableBody>
      </Table>
    </div>
  {/if}
</div>
