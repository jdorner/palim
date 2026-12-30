<script lang="ts">
import ArrowClockwiseIcon from "phosphor-svelte/lib/ArrowClockwiseIcon";
import CheckCircleIcon from "phosphor-svelte/lib/CheckCircleIcon";
import KeyIcon from "phosphor-svelte/lib/KeyIcon";
import LockSimpleIcon from "phosphor-svelte/lib/LockSimpleIcon";
import MagnifyingGlassIcon from "phosphor-svelte/lib/MagnifyingGlassIcon";
import PencilSimpleIcon from "phosphor-svelte/lib/PencilSimpleIcon";
import PlusIcon from "phosphor-svelte/lib/PlusIcon";
import ProhibitIcon from "phosphor-svelte/lib/ProhibitIcon";
import IconAction from "$lib/components/IconAction.svelte";
import LoadingIndicator from "$lib/components/LoadingIndicator.svelte";
import { AlertDialog } from "$lib/components/ui/alert-dialog";
import { Badge } from "$lib/components/ui/badge";
import { Button } from "$lib/components/ui/button";
import { Input } from "$lib/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "$lib/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "$lib/components/ui/tabs";
import { t } from "$lib/i18n.svelte";
import { identity } from "$lib/identity.svelte";
import { toast } from "$lib/toast.svelte";
import { PersistedTab } from "$lib/ui/persistedTab.svelte";
import { loadUsersAndRoles, updateUser } from "$lib/users/api";
import {
  disableLockReason,
  groupPermissions,
  isLastAdmin,
  isSystemUser,
  type RoleRow,
  type UserRow,
} from "$lib/users/userAdmin";
import { isReservedRole, ROLE_ADMIN, ROLE_WORKFLOWS } from "$shared/auth";
import { isLocale, LOCALE_NAMES } from "$shared/i18n";
import PasswordDialog from "../components/users/PasswordDialog.svelte";
import RoleDialog from "../components/users/RoleDialog.svelte";
import UserDialog from "../components/users/UserDialog.svelte";

/** Show the user search box once the list gets long enough to need it. */
const SEARCH_THRESHOLD = 8;

// --- Tabs (remembered per browser session, like Settings) ---
const activeTab = new PersistedTab("users-active-tab", "users", ["users", "roles"]);

// --- Data ---
let loading = $state(true);
let loadError = $state<string | null>(null);
let users = $state<UserRow[]>([]);
let roles = $state<RoleRow[]>([]);
let permissions = $state<string[]>([]);

// --- Feedback ---

// --- Dialogs and inline confirmations ---
let userDialog = $state<{ user: UserRow | null } | null>(null);
let passwordUser = $state<UserRow | null>(null);
let roleDialog = $state<{ role: RoleRow | null } | null>(null);
/** User waiting for the Disable confirmation dialog. */
let confirmDisable = $state<UserRow | null>(null);
let busyUserId = $state<string | null>(null);
let search = $state("");

const currentUserId = $derived(identity.user?.id);
const assignableRoles = $derived(roles.filter((r) => !isReservedRole(r.name)));
const visibleUsers = $derived.by(() => {
  const q = search.trim().toLowerCase();
  if (!q) return users;
  return users.filter((u) => u.username.toLowerCase().includes(q) || u.displayName?.toLowerCase().includes(q));
});

/** Case-insensitive, locale-aware name comparison for list ordering. */
function byName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

/**
 * Loads users and roles. The full-page spinner is shown only for the first
 * load; later refreshes keep the current list on screen.
 */
async function refresh() {
  try {
    const data = await loadUsersAndRoles();
    users = data.users.toSorted((x, y) => byName(x.username, y.username));
    roles = data.roles.toSorted((x, y) => byName(x.name, y.name));
    permissions = data.permissions;
    loadError = null;
  } catch (err) {
    const message = err instanceof Error ? err.message : t("common.unknownError");
    if (loading) loadError = message;
    else toast.error(message);
  } finally {
    loading = false;
  }
}

$effect(() => {
  refresh();
});

/** Retries a failed initial load, showing the spinner again. */
function retryLoad() {
  loading = true;
  refresh();
}

/** Closes all dialogs, shows the confirmation, and reloads the lists. */
async function handleSaved(message: string) {
  userDialog = null;
  passwordUser = null;
  roleDialog = null;
  toast.success(message);
  await refresh();
}

async function setDisabled(user: UserRow, disabled: boolean) {
  confirmDisable = null;
  busyUserId = user.id;
  try {
    await updateUser(user.id, { disabled });
    await handleSaved(t(disabled ? "users.disabledUser" : "users.enabledUser", { username: user.username }));
  } catch (err) {
    toast.error(err instanceof Error ? err.message : t("common.updateFailed"));
  } finally {
    busyUserId = null;
  }
}

/** Short inline label for why a user cannot be disabled. */
function shortDisableLock(user: UserRow): string | null {
  if (!disableLockReason(user, users, currentUserId)) return null;
  if (user.id === currentUserId) return t("users.lockYourAccount");
  return isLastAdmin(user, users) ? t("users.lockLastAdmin") : t("users.lockLocked");
}

/** Native name of the user's language, or "Browser default". */
function languageLabel(user: UserRow): string {
  return isLocale(user.locale) ? LOCALE_NAMES[user.locale] : t("language.browserDefault");
}

/** Compact per-resource summary of a role's permissions. */
function permissionSummary(role: RoleRow): { resource: string; actions: string }[] {
  const groups = groupPermissions(role.permissions);
  return groups.resources.map(({ resource, perms }) => ({
    resource,
    actions: groups.actions.filter((a) => perms.has(a)).join(", "),
  }));
}
</script>

{#if loading}
  <LoadingIndicator message={t("users.loading")} />
{:else if loadError}
  <div class="error-card flex flex-wrap items-start justify-between gap-3">
    <div class="min-w-0">
      <p class="error-card-message">{t("common.loadFailed")}</p>
      <p class="error-card-detail">{loadError}</p>
    </div>
    <Button size="sm" variant="outline" onclick={retryLoad}>
      <ArrowClockwiseIcon size={14} class="mr-1.5" aria-hidden="true" />
      {t("common.retry")}
    </Button>
  </div>
{:else}
  <Tabs value={activeTab.value} onValueChange={(tab) => activeTab.set(tab as "users" | "roles")} class="space-y-4">
    <div class="flex items-end gap-3 border-b border-border">
      <TabsList class="-mb-px">
        <TabsTrigger value="users">
          {t("users.tabUsers")} <span class="ml-1 text-xs text-muted-foreground">{users.length}</span>
        </TabsTrigger>
        <TabsTrigger value="roles">
          {t("users.tabRoles")} <span class="ml-1 text-xs text-muted-foreground">{roles.length}</span>
        </TabsTrigger>
      </TabsList>
      {#if activeTab.value === "roles"}
        <Button size="sm" class="mb-1 ml-auto" onclick={() => (roleDialog = { role: null })}>
          <PlusIcon size={14} class="mr-1.5" aria-hidden="true" />
          {t("users.addRole")}
        </Button>
      {:else}
        <Button size="sm" class="mb-1 ml-auto" onclick={() => (userDialog = { user: null })}>
          <PlusIcon size={14} class="mr-1.5" aria-hidden="true" />
          {t("users.addUser")}
        </Button>
      {/if}
    </div>

    <!-- ================= Users ================= -->
    <TabsContent value="users" class="space-y-3">
      {#if users.length > SEARCH_THRESHOLD}
        <div class="relative">
          <MagnifyingGlassIcon
            size={14}
            class="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            placeholder={t("users.filterUsers")}
            aria-label={t("users.filterUsers")}
            bind:value={search}
            class="w-48 pl-8 pr-3"
          />
        </div>
      {/if}

      <div class="rounded-md border border-border">
        <Table>
          <TableHeader class="bg-muted/30">
            <TableRow>
              <TableHead>{t("common.name")}</TableHead>
              <TableHead>{t("users.colRoles")}</TableHead>
              <TableHead class="hidden md:table-cell">{t("users.colLanguage")}</TableHead>
              <TableHead class="text-center">{t("common.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each visibleUsers as user (user.id)}
              {const system = $derived(isSystemUser(user))}
              <TableRow class={system ? "bg-muted/30" : ""}>
                <TableCell class={user.disabled ? "opacity-60" : ""}>
                  <div class="flex flex-wrap items-center gap-2">
                    {#if system}
                      <span class="font-medium">{user.username}</span>
                    {:else}
                      <a
                        href="#user-{user.id}"
                        class="font-medium"
                        onclick={(e) => {
                          e.preventDefault();
                          userDialog = { user };
                        }}
                      >
                        {user.username}
                      </a>
                    {/if}
                    {#if user.id === currentUserId}
                      <Badge variant="outline" class="px-1.5 py-0">{t("users.you")}</Badge>
                    {/if}
                    {#if user.kind === "portal"}
                      <Badge variant="outline" class="px-1.5 py-0">{t("users.portalBadge")}</Badge>
                    {/if}
                    {#if user.disabled}
                      <Badge variant="warning-outline" class="px-1.5 py-0">{t("users.disabledBadge")}</Badge>
                    {/if}
                  </div>
                  {#if user.displayName}
                    <span class="text-xs text-muted-foreground">{user.displayName}</span>
                  {:else if system}
                    <span class="text-xs text-muted-foreground"
                      >{user.roles.includes(ROLE_WORKFLOWS)
                        ? t("users.workflowsAccount")
                        : t("users.systemAccount")}</span
                    >
                  {/if}
                </TableCell>
                <TableCell class={user.disabled ? "opacity-60" : ""}>
                  <div class="flex flex-wrap gap-1">
                    {#each user.roles as role}
                      <Badge variant={role === ROLE_ADMIN ? "default" : "secondary"} class="font-mono font-normal">
                        {role}
                      </Badge>
                    {:else}
                      <span class="text-xs warning-text">{t("users.noRoles")}</span>
                    {/each}
                  </div>
                </TableCell>
                <TableCell
                  class="hidden md:table-cell text-xs text-muted-foreground {user.disabled ? "opacity-60" : ""}"
                >
                  {system ? "-" : languageLabel(user)}
                </TableCell>
                <TableCell class="w-1">
                  <!-- Three-column grid: the cell width is shared by all rows, so the actions line up -->
                  <div class="grid grid-cols-[auto_auto_1fr] items-center gap-1 whitespace-nowrap">
                    {#if system}
                      <span class="col-start-3 pl-2 text-xs text-muted-foreground">{t("users.readOnly")}</span>
                    {:else}
                      {const lock = $derived(shortDisableLock(user))}
                      <IconAction
                        label={t("common.edit")}
                        icon={PencilSimpleIcon}
                        onclick={() => (userDialog = { user })}
                      />
                      <IconAction label={t("users.password")} icon={KeyIcon} onclick={() => (passwordUser = user)} />
                      {#if user.disabled}
                        <IconAction
                          label={t("users.enable")}
                          icon={CheckCircleIcon}
                          disabled={busyUserId === user.id}
                          onclick={() => setDisabled(user, false)}
                        />
                      {:else if lock}
                        <span
                          class="inline-flex items-center gap-1 pl-2 text-xs text-muted-foreground"
                          title={disableLockReason(user, users, currentUserId, t)}
                        >
                          <LockSimpleIcon size={12} class="shrink-0" aria-hidden="true" />
                          {lock}
                        </span>
                      {:else}
                        <IconAction
                          label={t("users.disable")}
                          icon={ProhibitIcon}
                          tone="destructive"
                          disabled={busyUserId === user.id}
                          onclick={() => (confirmDisable = user)}
                        />
                      {/if}
                    {/if}
                  </div>
                </TableCell>
              </TableRow>
            {:else}
              <TableRow>
                <TableCell colspan={4} class="text-muted-foreground">{t("users.noMatch", { search })}</TableCell>
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      </div>
    </TabsContent>

    <!-- ================= Roles ================= -->
    <TabsContent value="roles" class="space-y-3">
      <div class="rounded-md border border-border">
        <Table>
          <TableHeader class="bg-muted/30">
            <TableRow>
              <TableHead>{t("common.name")}</TableHead>
              <TableHead class="hidden lg:table-cell">{t("common.description")}</TableHead>
              <TableHead>{t("users.colPermissions")}</TableHead>
              <TableHead class="text-right">{t("users.colUsers")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {#each roles as role (role.id)}
              <!-- h-15 matches the user rows (36px buttons + cell padding); acts as a min height on table rows -->
              <TableRow class="h-15">
                <TableCell class="whitespace-nowrap">
                  <span class="inline-flex items-center gap-2">
                    <a
                      href="#role-{role.id}"
                      class="font-medium"
                      onclick={(e) => {
                        e.preventDefault();
                        roleDialog = { role };
                      }}
                    >
                      {role.name}
                    </a>
                    {#if role.builtIn}
                      <Badge variant="outline" class="px-1.5 py-0">{t("users.builtIn")}</Badge>
                    {/if}
                  </span>
                </TableCell>
                <TableCell class="hidden lg:table-cell text-xs text-muted-foreground">
                  {role.description || "-"}
                </TableCell>
                <TableCell>
                  <div class="flex flex-wrap gap-1">
                    {#if role.name === ROLE_ADMIN}
                      <span class="text-xs text-muted-foreground">{t("users.allPermissions")}</span>
                    {:else}
                      {#each permissionSummary(role) as { resource, actions } (resource)}
                        <Badge variant="secondary" class="gap-1 font-normal">
                          <span class="font-mono">{resource}</span>
                          <span class="text-muted-foreground">{actions}</span>
                        </Badge>
                      {:else}
                        <span class="text-xs warning-text">{t("users.noPermissions")}</span>
                      {/each}
                    {/if}
                  </div>
                </TableCell>
                <TableCell class="w-1 text-right text-muted-foreground">{role.userCount}</TableCell>
              </TableRow>
            {/each}
          </TableBody>
        </Table>
      </div>
    </TabsContent>
  </Tabs>
{/if}

{#if userDialog}
  <UserDialog
    user={userDialog.user}
    {users}
    roles={assignableRoles}
    {currentUserId}
    onClose={() => (userDialog = null)}
    onSaved={handleSaved}
  />
{/if}

<AlertDialog
  open={confirmDisable !== null}
  title={t("users.confirmDisable")}
  description={confirmDisable ? t("users.disableConfirm", { username: confirmDisable.username }) : ""}
  confirmLabel={t("users.disable")}
  cancelLabel={t("common.cancel")}
  confirmVariant="destructive"
  onConfirm={() => {
    if (confirmDisable) setDisabled(confirmDisable, true);
  }}
  onCancel={() => {
    confirmDisable = null;
  }}
/>

{#if passwordUser}
  <PasswordDialog user={passwordUser} onClose={() => (passwordUser = null)} onSaved={handleSaved} />
{/if}

{#if roleDialog}
  <RoleDialog role={roleDialog.role} {permissions} onClose={() => (roleDialog = null)} onSaved={handleSaved} />
{/if}
