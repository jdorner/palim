---
title: Extension UI & Translations
description: Sidebar entries, Svelte pages, chat cards, the palim host API, the UI kit, server events, and translating an extension's UI, settings, secrets, and step types (i18n).
sidebar:
  label: UI & Translations
  order: 9
---

Extensions can add pages to the web UI: full Svelte 5 pages that render inside the app shell, use the same components and theme as core pages, and talk to the extension's own routes. Extensions ship plain `.svelte` sources; Palim compiles them when the extension activates, so no frontend toolchain is needed (this also works for extensions written by the agent).

## Sidebar Navigation

`manifest.ui.navigation` adds sidebar entries (at most 10):

| Field       | Description                                                                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `label`     | Sidebar text (1-50 characters)                                                                                                                                                                                                             |
| `route`     | App route, e.g. `/ext-page/<extension>/<page>` for an extension page                                                                                                                                                                       |
| `icon`      | Icon name from the frontend icon registry (`frontend/src/lib/ui/iconRegistry.ts`), e.g. `EnvelopeIcon`                                                                                                                                     |
| `order`     | Position (0-999, ascending). The built-in Job Queues entry sits at 100: lower values render above it, 100 and higher below                                                                                                                 |
| `iconColor` | Optional Tailwind classes for the icon, e.g. `text-violet-600 dark:text-violet-500`. Supported: `text-<color>-<shade>` and its `dark:` variant for every Tailwind color in shades 300-700 (other classes are not in the host's stylesheet) |
| `badgeKey`  | Optional badge source; only keys known to the frontend badge registry show a count                                                                                                                                                         |

Navigation routes under `/ext-page/` must point at the extension's own pages: `/ext-page/<other-extension>/...` or an undeclared page id is rejected at load time.

## Svelte Pages

Declare pages in `manifest.ui.pages` (at most 10) and put their sources under `ui/`:

```ts
const manifest = {
  name: "imap-fetch",
  version: "1.0.0",
  ui: {
    pages: [{ id: "accounts", title: "Mail accounts", entry: "ui/AccountsPage.svelte" }],
    navigation: [{ label: "Mail accounts", route: "/ext-page/imap-fetch/accounts", icon: "EnvelopeIcon", order: 60 }],
  },
} satisfies ExtensionManifest;
```

```text
imap-fetch/
├── index.ts
└── ui/
    ├── AccountsPage.svelte      # page entry (declared in the manifest)
    ├── ConnectWizard.svelte     # any number of child components
    ├── counter.svelte.ts        # runes modules (.svelte.ts / .svelte.js) work
    └── types.ts
```

| Field   | Description                                                      |
| ------- | ---------------------------------------------------------------- |
| `id`    | Page id, unique within the extension (`^[a-z0-9][a-z0-9-]*$`)    |
| `title` | Page title, shown in the header when no navigation entry matches |
| `entry` | The page component, a `.svelte` file under `ui/`                 |

A page is rendered at `/ext-page/<extension>/<id>`; `/ext-page/<extension>` shows the first page. Deeper paths (`/ext-page/<extension>/<id>/some/sub/path`) render the same page and expose the sub-path for in-page routing.

The page component receives the host API as its `palim` prop:

```svelte
<script lang="ts">
  import type { PalimHost } from "@ext/ui";
  import { Button, Card, CardContent, CardHeader, CardTitle } from "@palim/ui";
  import { onMount } from "svelte";

  let { palim }: { palim: PalimHost } = $props();

  let accounts: { name: string }[] = $state([]);

  onMount(async () => {
    accounts = (await palim.json<{ accounts: { name: string }[] }>("/accounts")).accounts;
  });

  async function remove(name: string) {
    if (!(await palim.confirm({ title: `Remove “${name}”?`, message: "This cannot be undone.", destructive: true }))) return;
    await palim.json(`/accounts/${encodeURIComponent(name)}`, { method: "DELETE" });
    palim.notify(`Removed “${name}”.`, "success");
  }
</script>

<Card>
  <CardHeader><CardTitle>Accounts</CardTitle></CardHeader>
  <CardContent class="space-y-2">
    {#each accounts as account (account.name)}
      <div class="flex items-center justify-between">
        {account.name}
        <Button variant="outline" size="xs" onclick={() => remove(account.name)}>Remove</Button>
      </div>
    {/each}
  </CardContent>
</Card>
```

## The `palim` Host API

Pages run with their own Svelte runtime, so they cannot share stores or context with the app. Everything a page needs from the app goes through `palim` (types in `shared/extensionUi.ts`, importable as `@ext/ui`):

| Member                   | Description                                                                                                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extension`              | `{ name, version }` of the owning extension                                                                                                                                         |
| `page`                   | `{ id, path, query }`: page id, sub-path below the page route, and query. Also a Svelte store: `$page` updates on in-page navigation                                                |
| `fetch(path, init?)`     | Authenticated fetch. `/api/...` and `/ext/...` are used as is; other paths are relative to the extension's routes (`"/accounts"` → `/ext/<name>/accounts`). A 401 logs the user out |
| `json<T>(path, init?)`   | Like `fetch`, but `init.body` is JSON-encoded, the response is parsed, and a non-2xx status throws an `Error` with the response's `error` message                                   |
| `onEvent(handler)`       | Receives events sent with `ctx.ui.emit()`; returns an unsubscribe function                                                                                                          |
| `theme`                  | `{ dark }`; also a Svelte store: `$theme` is `true` in dark mode                                                                                                                    |
| `i18n`                   | `{ locale, t, format }` for the active language; also a Svelte store. See [Translations](#translations)                                                                             |
| `user`                   | `{ username, displayName, can(action, subject) }` for UI gating (the server enforces)                                                                                               |
| `navigate(path)`         | Navigate the app, e.g. to `/workflows` or a sub-path of this page                                                                                                                   |
| `notify(message, kind?)` | Toast in the bottom-right corner (`"info"`, `"success"`, `"error"`). Info and success fade out, errors stay until dismissed                                                         |
| `confirm(options)`       | Host confirm dialog: `{ title, message, confirmLabel?, destructive? }` → `Promise<boolean>`                                                                                         |

Host state is exposed as stores rather than runes because runes do not cross Svelte runtimes:

```svelte
<script lang="ts">
  let { palim }: { palim: PalimHost } = $props();
  const page = palim.page;
</script>

{#if $page.path === ""}
  <AccountList {palim} />
{:else}
  <AccountDetail {palim} name={$page.path} />
{/if}
```

## UI Kit and Styling

`@palim/ui` (`frontend/src/lib/extensionKit.ts`) exports the core components, compiled into the extension's bundle so pages look exactly like core pages:

- Primitives: `Button`, `Badge`, `Card` (+ `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`), `Checkbox`, `Label`, `Select` (+ parts), `Table` (+ parts), `Dialog`, `AlertDialog`
- Form fields: `Input`, `Textarea` and `NativeSelect` (a styled native `<select>`; use `Select` only when options need rich content). They share one border, focus ring and disabled state, take `bind:value` and `bind:ref`, `invalid` for a red border with `aria-invalid`, and `size`: `default` for forms, `sm` for dense panels, `lg` for touch-first pages. `fieldVariants({ size })` gives the same classes for a field the kit does not cover.
- Tabs: `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` (bits-ui tabs in the app's underlined style; `size="sm"` on the trigger for dense panels). `tabsTriggerVariants({ size })` and `TABS_LIST_CLASS` give the same look to tabs the components do not fit, such as sub-page navigation buttons with `aria-current="page"`.
- Components: `LoadingIndicator`, `ToggleSwitch`, `StatusDot`, `MultiSelect`, `InfoTip` (an (i) icon next to a field label that shows its explanation as a tooltip, used instead of a hint line under the field), `IconAction` (an icon-only ghost button for list row actions such as edit or delete, with its label as tooltip; `tone="destructive"` tints it muted red, `size="xs"` for compact lists. Rightmost goes the delete action; ask for confirmation with `palim.confirm` before deleting)
- Helpers: `cn` (class merging)

The kit is a public API. Only stateless components are exported. A stateful module (router, stores, WebSocket connection) would be instantiated a second time inside the bundle, so pages use the `palim` host instead.

**Tailwind:** pages can use Tailwind utility classes. The build scans `ui/` and emits the utilities the extension uses against the app's theme tokens (`frontend/src/theme.css`: `bg-background`, `text-muted-foreground`, `border-input`, `text-destructive`, ...), so `dark:` variants and theme colors match the app. Component-scoped `<style>` blocks work too.

**Content Security Policy:** pages run under Palim's [CSP](/reference/api-security-model/#security-headers). Scripts, images, fonts and requests come only from Palim's own origin (`data:` and `blob:` images are fine), so bundle assets instead of loading them from a CDN. Inline styles are allowed; inline scripts and `eval` are not. An HTML page that an extension route returns itself gets the same policy unless it sets its own `Content-Security-Policy` header.

**Packages:** besides `svelte` (pinned to Palim's version) and `@palim/ui`, pages may import `phosphor-svelte` (icons, e.g. `phosphor-svelte/lib/StarIcon`), `bits-ui`, `clsx`, `tailwind-merge`, and `tailwind-variants` without installing them. Other packages must be listed in the extension's `package.json`.

## Server Events

Push updates to open pages instead of polling:

```ts
// index.ts
ctx.ui.emit("account-connected", { name: "work-mail" });
```

```svelte
<script lang="ts">
  import { onMount } from "svelte";
  let { palim }: { palim: PalimHost } = $props();
  onMount(() => palim.onEvent((event, data) => {
    if (event === "account-connected") reload();
  }));
</script>
```

Events go to every connected client. Send identifiers and let the page fetch details through the extension's (authenticated) routes.

## Translations

The UI ships in English and German. Each user picks a language in the user menu, or an admin sets it on the Users & Roles page. "Browser default" follows the browser language. Extensions translate their UI through the same mechanism: they ship catalogs, and the host resolves them for the active language. Catalogs are not only for pages: an extension without any UI ships them too, to translate its description, settings, secrets, and step types (see [Manifest and schema metadata](#manifest-and-schema-metadata) below).

**Catalogs** live in `locales/<locale>.json` next to `index.ts`, one file per supported locale (`en`, `de`). A catalog is nested JSON with string leaves; keys are addressed with dots (`{ "list": { "empty": "No tables yet." } }` → `list.empty`). English is the fallback for missing keys. Malformed files and unsupported locales are skipped with a warning and never fail activation. For external extensions, saving a catalog reloads it and open pages update immediately.

**Interpolation and plurals.** `{name}` placeholders are filled from the parameters. Plurals use i18next-style suffixes, chosen by the language's plural rules when a numeric `count` is passed; `{count}` is rendered with the locale's number format (`1,234` / `1.234`):

```json
{ "rows_one": "{count} row", "rows_other": "{count} rows" }
```

**In pages**, `palim.i18n` is a Svelte store of `{ locale, t, format }` that updates when the user switches language:

```svelte
<script lang="ts">
  import type { PalimHost } from "@ext/ui";
  let { palim }: { palim: PalimHost } = $props();
  const i18n = $derived(palim.i18n);
</script>

<h2>{$i18n.t("list.title")}</h2>
<p>{$i18n.t("rows", { count: table.rowCount })}</p>
<time>{$i18n.format.date(table.updatedAt)}</time>
<button>{$i18n.t("common.save")}</button>
```

`t` looks up the extension's catalog first, then the core UI catalog, so core keys such as `common.save`, `common.cancel`, and `common.delete` can be reused. `format` has `date`, `number`, `relative` (`"3 minutes ago"`), and `list` (`"a, b, and c"`). Outside markup, for example in `palim.notify(...)` or `palim.confirm(...)`, read the current snapshot with `palim.i18n.current.t(...)`. Nested components that do not receive `palim` call `useI18n()` from `@ext/ui`, which returns the same store:

```svelte
<script lang="ts">
  import { useI18n } from "@ext/ui";
  const i18n = useI18n();
</script>

<th>{$i18n.t("columns.type")}</th>
```

`@palim/ui` components (dialogs, `MultiSelect`, `LoadingIndicator`, ...) translate their built-in labels automatically.

### Manifest and schema metadata

Manifest and schema metadata stays English in the code. The host translates it through reserved catalog keys and falls back to the English text when a key is missing:

| Key                                                 | Translates                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------- |
| `description`                                       | The extension description (settings page)                                        |
| `nav.<route>`                                       | A sidebar entry, e.g. `nav./ext-page/datatables/tables`                          |
| `pages.<id>.title`                                  | A page title                                                                     |
| `settings.<prop>.title` / `.description`            | A settings field                                                                 |
| `secrets.<KEY>.description`, `secretGroups.<group>` | Secret descriptions and group headings                                           |
| `steps.<type>.label`                                | A workflow step type label                                                       |
| `steps.<type>.description`                          | A workflow step type description (step picker)                                   |
| `steps.<type>.config.<prop>.title` / `.description` | A step config field; nested fields extend the path (`config.where.column.title`) |
| `triggers.<type>.label` / `.description`            | A workflow trigger type (trigger panel, trigger node, workflow list)             |

See `src/extensions/datatables/locales/` for a complete example.

## Chat Cards

The chat agent shows Palim objects as cards in the conversation with the sandbox program `present` (`present workflow daily-report`). An extension adds a card type of its own in two parts: the backend type, which decides what the agent may present, and a Svelte component, which renders the card's body. See "Chat cards" in `ARCHITECTURE.md` in the repository for the model behind it.

**Backend:** register the type in `initialize()`. Its full name is `<extension>:<name>`, so an extension can never replace a built-in type or another extension's:

```ts
ctx.present.register("table", {
  description: "A data table: its columns, row count and first rows.", // one line in `present --help`
  refHint: "<table-name>",
  validate: (ref) => (store.getTable(ref) ? undefined : `no data table "${ref}"`), // message for the agent
  summarize: (ref) => `Data table ${ref}: ${store.rowCount(ref)} rows`, // the agent's output and the card's fallback
});
// The agent runs: present datatables:table leads
```

| Field          | Description                                                                                                                                     |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `description`  | One line for `present --help`: what the card shows and offers                                                                                   |
| `refHint`      | What the ref names, for `present --help` (e.g. `<table-name>`)                                                                                  |
| `dataSchema`   | Optional TypeBox schema of `--data '<json>'`: a proposal for an object that does not exist yet, or a view of one that does (the data table card's filters). Capped at 8 KB; never put a secret value in it |
| `validate`     | Optional check of ref and proposal; return an error message for the agent, or `undefined`                                                       |
| `canonicalRef` | Optional: the ref to store, when the agent's form differs from the one the card links                                                           |
| `summarize`    | One line describing the object. The agent gets it as the command's output; the card shows it when it cannot render or load the object           |
| `notes`        | Optional: what the agent is told after an action in the card, one sentence per action with `{ref}` for the ref (`{ import: "The user imported rows into table {ref}." }`) |

The entry stores only `{ type, ref, data?, summary }`, never a copy of the object. The card loads it live with the viewer's session, so it is current and the viewer's permissions apply. The registration is removed when the extension is disabled.

**Frontend:** declare the card body in `manifest.ui.presenters` (at most 10). It is compiled with the pages, into the same stylesheet:

```ts
ui: {
  pages: [{ id: "tables", title: "Data Tables", entry: "ui/DataTablesPage.svelte" }],
  presenters: [
    {
      type: "table",
      entry: "ui/TableCard.svelte",
      icon: "TableIcon",
      link: { page: "tables", path: "t/{ref}", query: ["filters", "sort"] },
    },
  ],
  navigation: [/* ... */],
},
```

| Field   | Description                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `type`  | The name given to `ctx.present.register` (without the extension prefix; type names are unique within the extension)                 |
| `entry` | The card body component, a `.svelte` file under `ui/`                                                                               |
| `icon`  | Optional header icon from the icon registry, as in `navigation[].icon`                                                              |
| `link`  | Optional "Open" link: one of the extension's own `page`s, a `path` below it in which `{ref}` is replaced by the URL-encoded ref, and `query`, the fields of the entry's `data` the link carries as query parameters (strings as they are, other values as JSON; at most 8). The page reads them from `palim.page.query` |

The host draws the card frame (icon, ref, "Open" link) and mounts the body with three props: `palim` (the [host API](#the-palim-host-api); `palim.page` has the id `""` and an empty path, since a card is not a page), `entry` (`{ type, ref, data?, summary }`), and `card`:

```svelte
<script lang="ts">
  import type { PalimCard, PalimHost, PresentEntry } from "@ext/ui";
  import { LoadingIndicator } from "@palim/ui";
  import { onMount } from "svelte";

  let { palim, entry, card }: { palim: PalimHost; entry: PresentEntry; card: PalimCard } = $props();
  let table: { label: string; rowCount: number } | null = $state(null);

  onMount(async () => {
    const res = await palim.fetch(`/tables/${encodeURIComponent(entry.ref)}`);
    if (res.status === 404) return card.gone(); // deleted, renamed, or not visible to the viewer
    table = (await res.json()).table;
  });
</script>

{#if table}{table.label}: {table.rowCount} rows{:else}<LoadingIndicator />{/if}
```

- `card.gone()` switches the card to the stored summary, muted, with "No longer available". Call it when the object answers 404.
- Actions in the card call the extension's routes as the viewer. Confirm destructive or outward-facing ones with `palim.confirm`.
- `card.note(action)` tells the agent about an action once it succeeded (`card.note("import")`). The note goes with the user's next chat message, rendered from the type's `notes` template; an action without a template is dropped. Action names are lowercase letters, digits and dashes. Never pass form values: the note names only the action.
- A type without a declared body, a body that fails to build or mount, and clients that cannot render cards (Telegram) show the summary instead.

See `src/extensions/datatables/presentType.ts` and `ui/TableCard.svelte` for a complete example.

## Build, Caching, and Hot Reload

- Pages and card bodies are compiled when the extension activates (boot, enable, hot load) with `Bun.build`, the Svelte compiler, and Tailwind. Output goes to `<DATA_DIR>/ext-ui/<extension>/<hash>/` and is served publicly from `/ext-ui/...` with immutable caching.
- The hash covers the extension's `ui/` sources, its page and card declarations, and Palim's UI kit and build pipeline. Unchanged extensions are not rebuilt across restarts; older builds are removed.
- For external extensions, saving a file under `ui/` rebuilds the pages and cards and remounts open pages and cards within about a second, without reloading the extension. Built-in extensions rebuild on restart.
- Build errors do not fail activation: the page shows the error with file, line, and column, and the server logs it.

## Page Rules

- Entries must be `.svelte` files under `ui/`.
- Frontend internals (`$lib/*`) cannot be imported; the build fails with an explanatory error. Use `@palim/ui` and `palim`.
- UI bundles are public static files. They must not contain secrets; data belongs behind the extension's authenticated `/ext/<name>/` routes.
- Pages run in the app's document with the user's session, like core pages. Extensions are trusted code (they already run in-process on the server).
