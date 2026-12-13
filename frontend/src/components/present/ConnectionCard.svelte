<script lang="ts">
import PlugsConnectedIcon from "phosphor-svelte/lib/PlugsConnectedIcon";
import SignInIcon from "phosphor-svelte/lib/SignInIcon";
import { onDestroy, untrack } from "svelte";
import { onReconnect } from "$lib/appStore";
import { authFetch } from "$lib/auth";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { authModeLabel, connectionTypeLabel } from "$lib/connections/connectionText";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { cardNoter } from "$lib/present/cardNotes";
import type { PresenterProps } from "$lib/present/presenters";
import { onConnectionsChanged, proposalConfig, proposalConsumers, proposalString } from "$lib/present/setupCards";
import { toast } from "$lib/toast.svelte";
import { responseError } from "$lib/utils";
import { type ConnectionInfo, type ConnectionTypeInfo, signsInUser } from "$shared/connections";
import { missingConsumerPatterns } from "$shared/consumers";
import ConnectionForm from "../connections/ConnectionForm.svelte";
import ConnectionSignIn, { type SignInResult } from "../connections/ConnectionSignIn.svelte";
import ConnectionStatusBadge from "../connections/ConnectionStatusBadge.svelte";
import PresentCard from "./PresentCard.svelte";

/**
 * Chat card for a connection (DESIGN.md §5.11). An existing connection shows
 * its type, status and consumers; the user can edit it, sign it in, and allow
 * the consumers the agent proposed. A missing one shows the connection form
 * prefilled from the proposal (secret fields empty) with "Create".
 */
let { entry }: PresenterProps = $props();
const note = cardNoter(() => entry);

const name = $derived(entry.ref);
const proposedConsumers = $derived(proposalConsumers(entry.data));

let connection = $state<ConnectionInfo | null>(null);
let types = $state<ConnectionTypeInfo[]>([]);
let loading = $state(true);
let missing = $state(false);
let loadError = $state<string | null>(null);

let editing = $state(false);
let signingIn = $state(false);
let confirmingAllow = $state(false);
let allowing = $state(false);

const canWrite = $derived(identity.can("manage", "Secret"));
const type = $derived(connection ? types.find((candidate) => candidate.type === connection?.type) : undefined);
const mode = $derived(type?.authModes.find((candidate) => candidate.id === connection?.authMode));
const missingAccess = $derived(connection ? missingConsumerPatterns(connection.consumers, proposedConsumers) : []);
/** Type and sign-in method, as labels. */
const typeLine = $derived(
  connection
    ? [type ? connectionTypeLabel(type) : connection.type, ...(type && mode ? [authModeLabel(type, mode)] : [])].join(
        " · ",
      )
    : "",
);
const needsSignIn = $derived(
  connection !== null && signsInUser(connection) && (!connection.oauth?.signedIn || connection.status !== "ok"),
);
/** A missing connection with a usable proposal is offered for creation; without one it is gone. */
const proposedType = $derived(proposalString(entry.data, "type"));

let request = 0;
/**
 * Loads the connection and the connection types.
 *
 * @param silent - Refresh in place without the loading state
 */
async function load(silent = false) {
  const current = name;
  const id = ++request;
  if (!silent) loading = true;
  try {
    const [res, typesRes] = await Promise.all([
      authFetch(`/api/connections/${encodeURIComponent(current)}`),
      authFetch("/api/connection-types"),
    ]);
    if (id !== request) return;
    if (!typesRes.ok) throw new Error(await responseError(typesRes));
    types = (await typesRes.json()).types as ConnectionTypeInfo[];
    if (res.status === 404) {
      connection = null;
      missing = true;
    } else {
      if (!res.ok) throw new Error(await responseError(res));
      connection = (await res.json()) as ConnectionInfo;
      missing = false;
    }
    loadError = null;
  } catch (err) {
    if (id === request && !silent) loadError = err instanceof Error ? err.message : String(err);
  } finally {
    if (id === request) loading = false;
  }
}

$effect(() => {
  void name;
  untrack(() => load());
});

const unsubChanged = onConnectionsChanged(() => load(true));
const unsubReconnect = onReconnect(() => load(true));
onDestroy(() => {
  unsubChanged();
  unsubReconnect();
});

/**
 * After creating or editing: show the result and, for an OAuth2 connection
 * without tokens, go straight to the sign-in (as the connections page does).
 *
 * @param saved - The saved connection
 */
function handleSaved(saved: ConnectionInfo) {
  toast.success(t("connections.saved", { name: saved.name }));
  note(missing ? "create" : "update");
  editing = false;
  connection = saved;
  missing = false;
  if (signsInUser(saved) && !saved.oauth?.signedIn) signingIn = true;
  load(true);
}

/**
 * Closes the sign-in and shows its result.
 *
 * @param result - The finished sign-in
 */
function handleSignedIn(result: SignInResult) {
  signingIn = false;
  if (result.missingScopes.length > 0) toast.info(t("connections.signIn.doneMissing", { name: result.name }));
  else if (result.account)
    toast.success(t("connections.signIn.doneAs", { name: result.name, account: result.account }));
  else toast.success(t("connections.signIn.done", { name: result.name }));
  note("sign-in");
  load(true);
}

/** Adds the proposed consumers the connection lacks; its secrets are kept. */
async function allowAccess() {
  if (!connection || allowing) return;
  const current = connection;
  allowing = true;
  try {
    const res = await authFetch(`/api/connections/${encodeURIComponent(current.name)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: current.type,
        authMode: current.authMode,
        description: current.description ?? null,
        config: current.config,
        consumers: [...current.consumers, ...missingAccess],
      }),
    });
    if (!res.ok) throw new Error(await responseError(res));
    connection = (await res.json()) as ConnectionInfo;
    toast.success(t("connections.saved", { name: current.name }));
    note("allow");
  } catch (err) {
    toast.error(t("chat.present.setup.saveFailed", { error: err instanceof Error ? err.message : String(err) }));
  } finally {
    allowing = false;
  }
}
</script>

<PresentCard
  title={name}
  summary={entry.summary}
  icon={PlugsConnectedIcon}
  href={connection ? "#/connections" : undefined}
  loading={loading && !connection && !missing}
  gone={missing && !proposedType}
>
  {#if loadError && !connection && !missing}
    <div class="error-card">
      <p class="error-card-message">{t("chat.present.loadFailed", { error: loadError })}</p>
      <Button size="xs" variant="outline" class="mt-2" onclick={() => load()}>{t("common.retry")}</Button>
    </div>
  {:else if connection}
    <div class="space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-muted-foreground">{typeLine}</span>
        <ConnectionStatusBadge {connection} />
        {#if connection.oauth?.account}
          <span class="text-xs text-muted-foreground">
            {t("connections.signedInAs", { account: connection.oauth.account })}
          </span>
        {/if}
      </div>
      {#if connection.description}
        <p class="text-muted-foreground line-clamp-2">{connection.description}</p>
      {/if}
      {#if connection.consumers.length > 0}
        <div class="flex min-w-0 flex-wrap items-center gap-1">
          {#each connection.consumers as consumer (consumer)}
            <Badge variant="secondary" class="max-w-full font-mono font-normal" title={consumer}>
              <span class="min-w-0 truncate">{consumer}</span>
            </Badge>
          {/each}
        </div>
      {/if}
      {#if missingAccess.length > 0}
        <p class="text-xs warning-text">
          {t("chat.present.setup.missingAccess", { patterns: missingAccess.join(", ") })}
        </p>
      {/if}
      {#if canWrite}
        <div class="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="outline" onclick={() => (editing = true)}>{t("common.edit")}</Button>
          {#if needsSignIn}
            <Button
              size="sm"
              variant={missingAccess.length > 0 ? "outline" : "default"}
              onclick={() => (signingIn = true)}
            >
              <SignInIcon size={14} class="mr-1" aria-hidden="true" />
              {connection.oauth?.signedIn ? t("connections.signIn.again") : t("connections.signIn.action")}
            </Button>
          {/if}
          {#if missingAccess.length > 0}
            <Button size="sm" disabled={allowing} onclick={() => (confirmingAllow = true)}>
              {t("chat.present.setup.allow")}
            </Button>
          {/if}
        </div>
      {/if}
    </div>

    {#if editing}
      <ConnectionForm {types} {connection} onSaved={handleSaved} onCancel={() => (editing = false)} />
    {/if}
    {#if signingIn}
      <ConnectionSignIn {connection} onDone={handleSignedIn} onCancel={() => (signingIn = false)} />
    {/if}
    <AlertDialog
      open={confirmingAllow}
      title={t("chat.present.setup.allowConfirmTitle")}
      description={t("chat.present.setup.allowConfirmMessage", { patterns: missingAccess.join(", "), name })}
      confirmLabel={t("chat.present.setup.allow")}
      cancelLabel={t("common.cancel")}
      confirmVariant="default"
      onConfirm={() => {
        confirmingAllow = false;
        allowAccess();
      }}
      onCancel={() => {
        confirmingAllow = false;
      }}
    />
  {:else if missing && proposedType}
    <div class="space-y-3">
      <p class="text-muted-foreground">{t("chat.present.connection.proposed")}</p>
      {#if canWrite}
        <ConnectionForm
          inline
          nameLocked
          {types}
          connection={null}
          initial={{
            name,
            type: proposedType,
            authMode: proposalString(entry.data, "authMode"),
            description: proposalString(entry.data, "description"),
            config: proposalConfig(entry.data),
            consumers: proposedConsumers,
          }}
          onSaved={handleSaved}
        />
      {:else}
        <p class="text-xs text-muted-foreground">{t("chat.present.setup.noPermission")}</p>
      {/if}
    </div>
  {/if}
</PresentCard>
