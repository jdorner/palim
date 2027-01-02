# DESIGN.md

Design and UX rules for the operator UI (`frontend/`), the end-user portal (`portal/`) and extension pages (`src/extensions/*/ui`). The rules come from the existing frontend. Where the code had competing patterns, one was chosen and the others count as violations.

Each rule says what to do, which component to use, and why.

## 1. Principles

1. **One way per job.** Each task (confirm, notify, edit, show status) has exactly one pattern. Reuse it before inventing a variant.
2. **Calm, dense, operator-first.** The operator UI is a tool for people who use it daily: compact lists, icon actions, muted secondary text, color only where it carries meaning.
3. **Tokens, not colors.** Colors come from theme tokens (`primary`, `muted`, `destructive`, ...) so light and dark mode and extension pages stay in step.
4. **Every state is designed.** Every view that loads data shows a loading, an error, an empty and a filled state.
5. **Nothing is lost silently.** Destructive actions ask for confirmation, unsaved changes are visible, failures are shown with the server's reason.

## 2. Foundations

### Color

- Use theme tokens only: `background`, `foreground`, `card`, `primary`, `secondary`, `muted`, `muted-foreground`, `accent`, `destructive`, `border`, `input`, `ring`. Their values are defined in `frontend/src/tokens.css` (shared by the app and the portal) and mapped in `frontend/src/theme.css`, which extension pages share.
- Semantic colors outside the tokens go through the classes in `frontend/src/semantic.css` (app, portal and extension pages):
  - Warning: `.warning-box`, `.warning-banner`, `.warning-text` (amber, contrast-checked for light mode)
  - Error: `.error-card`, `.error-card-message`, `.error-card-detail`
  - Success: `.success-text` (green, for icons and short text: set, copied, completed)
- Raw palette colors (`text-red-500`, `bg-amber-400`, ...) are allowed only in:
  - status visuals with a fixed meaning (`StatusDot`, `Badge` variants, workflow graph nodes in `lib/workflows/graph/nodeVisuals.ts`)
  - extension nav icon colors (manifest `iconColor`)
- Dialog header bands are tinted with a tone, never colored by hand: by default the page's section color (the shell sets `--dialog-tone` from the sidebar/page header icon color), the `tone` prop for a dialog about a typed object (e.g. job logs use the job's automation color), red for destructive `AlertDialog` confirmations. The band is a light tint of the tone; the separator below it uses the same tone with more color (`lib/ui/dialogTone.ts`).
- Every color needs a dark variant. Check both themes.
- Status color meaning: grey = waiting/unknown, blue (pulsing) = active, amber = waiting for a signal/warning, green = completed/success, red = failed/destructive.

### Typography

| Use                                        | Class                                                                       |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| Page title (rendered by `App.svelte` only) | `text-2xl font-bold`                                                        |
| Section heading                            | `text-lg font-semibold` or `CardTitle`                                      |
| Body, table cells, inputs                  | `text-sm`                                                                   |
| Field labels, secondary lines, hints       | `text-xs` (labels `font-medium text-muted-foreground`)                      |
| IDs, slugs, paths, JSON, code              | `font-mono`, see [Identifiers, paths and code](#identifiers-paths-and-code) |

- `text-xs` (12px) is the minimum for normal UI. `text-[11px]` is allowed only in dense visuals: workflow graph nodes, the step panel, sidebar counters. Badges always use their built-in `text-xs`. Never use anything smaller than 11px.
- Placeholders are italic (global rule). Don't override this.

### Spacing and shape

- Page content sits in the `p-6` frame of `App.svelte`. Pages don't add their own outer padding.
- Vertical rhythm: `space-y-4` between page sections, `space-y-3` inside a card or form, `space-y-1` between a label and its field.
- Radius: `rounded-md` for controls, cards and tables. `rounded-lg` for dialogs. `rounded-full` for badges and dots.
- Borders: `border border-border`. Tables sit in `rounded-md border border-border`.

### Identifiers, paths and code

Everything a machine reads is monospace: slugs, ids, keys, variable and secret names, cron expressions, glob patterns, file paths, URLs and endpoints, commands, expressions, JSON.

| Case                                                             | Style                                                                                                                                                                 | Example                                                   |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| The identifier _is_ the object's name (no separate display name) | Normal name style `font-medium`, **not** mono                                                                                                                         | workflow name, connection name, MCP server name, username |
| Slug or id as secondary line under a display name                | `text-xs font-mono text-muted-foreground` (+ `truncate`)                                                                                                              | webhook slug, file watcher slug, table key                |
| Identifier, path or URL in its own table column or detail line   | `font-mono text-xs`, plain foreground or `text-muted-foreground`, no background                                                                                       | schedule id, file watcher path, MCP command               |
| Value the user copies and uses elsewhere                         | Chip `font-mono text-xs bg-muted px-1.5 py-0.5 rounded` with `truncate` + `title`, followed by `CopyAction` (an `IconAction`, size `xs`, that confirms with "Copied") | webhook endpoint URL, device sign-in code                 |
| Identifier inside running text                                   | `<code>` in the size of the surrounding text, `font-mono`, no background                                                                                              | "Add JSON5 files to `<AGENT_WORK_DIR>/workflows/`"        |
| Several values of one kind (patterns, roles, skills)             | Value chips, see [Badges](#42-badges)                                                                                                                                 | file watcher patterns                                     |
| Multi-line code, JSON, logs                                      | `CodeBlock`, or `font-mono text-xs bg-muted p-2 rounded whitespace-pre-wrap`                                                                                          | run logs                                                  |

- A background marks something to copy, not "this is technical". Don't use it otherwise.
- Long paths and URLs use `truncate` with the full value in `title`, or `break-all` in detail views. They never overflow.
- Labels in front of values are translated ("Path:" is a UI string).

### Icons

- Phosphor only (`phosphor-svelte/lib/<Name>Icon`), with one import per icon.
- Sizes: 14 in `xs` buttons, 16 in default buttons and icon actions, 20 for loading spinners, 24 (`w-6 h-6`) in page titles.
- Decorative icons get `aria-hidden="true"`. An icon without text needs an accessible name: use `IconAction`, or `aria-label`.

## 3. Layout

- **App shell** (`App.svelte`): collapsible `Sidebar` on the left, content on the right. The shell renders the page header (`h1` with page icon and title, plus header actions). **Pages never render their own `h1`.**
- **Navigation**: core pages and extension pages (`ui.navigation` in the manifest) appear in the sidebar. Admin areas (Connections, Users, Settings) sit in the bottom section. A collapsed sidebar shows labels as tooltips.
- **Routing**: hash-based. Every page that deserves a link has a route. Detail views (workflow, run) have their own route, not a modal.
- **Full-height pages** (chat, workflow editor) manage their own scrolling. All other pages scroll as a whole.
- **Responsive**: below `lg` the sidebar collapses to icons (or an overlay), so content keeps its width. Lists switch between cards (`.responsive-cards`, < 1024px) and a table (`.responsive-table`, ≥ 1024px). Simple tables with few columns may instead hide less important columns (`hidden md:table-cell`).

## 4. Components

Use the kit components in `frontend/src/lib/components/ui` and the shared components in `frontend/src/components`. `@palim/ui` (`lib/extensionKit.ts`) exports the stateless subset for extensions and the portal.

| Need                            | Use                                                                                                                                                                                                        | Not                                                            |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Button                          | `Button`; choose variant and size by [Buttons](#41-buttons)                                                                                                                                                | raw `<button>` with hand-written classes                       |
| Icon-only row action            | `IconAction` (tooltip and accessible name built in)                                                                                                                                                        | `Button size="icon"` without a label                           |
| Copy a value                    | `CopyAction` (an `IconAction` that copies and confirms with "Copied")                                                                                                                                      | your own clipboard code and check icon                         |
| Delete a row                    | `DeleteButton` (confirm + DELETE + error)                                                                                                                                                                  | your own confirm flow                                          |
| Confirm                         | `AlertDialog` (`confirmVariant="destructive"` for destructive actions)                                                                                                                                     | `confirm()`, inline "are you sure" text                        |
| Form or content in an overlay   | `Dialog` (tinted title band, optional `tone`/`icon`, Escape, backdrop, Ctrl/Cmd+S, autofocus)                                                                                                              | your own `fixed inset-0` modal                                 |
| Text input                      | `Input`. `size="sm"` in dense panels (step panel, editor rows), `size="lg"` on touch-first pages (portal, login). `invalid` for a field with an error.                                                     | `<input>` with hand-written classes, local `inputClass` copies |
| Multi-line input                | `Textarea` (same sizes and states as `Input`)                                                                                                                                                              | `<textarea>` with hand-written classes                         |
| Select in a form                | `NativeSelect`, a styled native `<select>` (same sizes and states as `Input`). Use the bits-ui `Select` only when options need rich content.                                                               | `<select>` with hand-written classes                           |
| Multi-select / tags             | `MultiSelect`                                                                                                                                                                                              | —                                                              |
| Checkbox / on-off               | `Checkbox` for a choice in a form. `ToggleSwitch` for "enabled" states that take effect immediately.                                                                                                       | `<input type="checkbox">` with your own styling                |
| Field label                     | `Label`, or `<label class="text-xs font-medium text-muted-foreground">`                                                                                                                                    | `text-sm` labels                                               |
| Field explanation               | `InfoTip` next to the label. A visible hint line under the field (`text-xs text-muted-foreground`) only for what the user must see while typing: format, default value, a consequence.                     | explanatory paragraphs under every field                       |
| Tabs                            | `Tabs`, `TabsList`, `TabsTrigger`, `TabsContent` (underlined style; `size="sm"` in dense panels). `tabsTriggerVariants` for tabs that cannot use them, e.g. sub-page navigation with `aria-current="page"` | bits-ui `Tabs` with your own classes, a new tab style          |
| Table                           | `Table*` with `TableHeader class="bg-muted/30"`                                                                                                                                                            | raw `<table>`                                                  |
| Card / grouped block            | `Card*`                                                                                                                                                                                                    | —                                                              |
| Status                          | `StatusDot` + label for executions, `Badge` for configured objects; see [Status](#43-status)                                                                                                               | colored text                                                   |
| Loading                         | `LoadingIndicator` (shows after 350ms)                                                                                                                                                                     | your own spinner and text                                      |
| Transient feedback              | `toast.success()` / `toast.error()` / `toast.info()` from `$lib/toast.svelte` (rendered by `Toaster` in the bottom-right corner); extensions call `palim.notify`                                           | inline success lines, your own `fixed bottom-4` boxes          |
| Persistent error                | `.error-card` (+ `role="alert"` for errors caused by an action)                                                                                                                                            | bare `text-destructive` paragraphs for page-level errors       |
| Warning                         | `.warning-box` / `.warning-banner`                                                                                                                                                                         | raw amber classes                                              |
| Standing neutral hint on a page | `.info-banner` with an `InfoIcon`                                                                                                                                                                          | a toast, which disappears                                      |
| Missing permission              | `PermissionNotice`; see [Feedback](#54-feedback)                                                                                                                                                           | an action that fails with "Forbidden"                          |
| Combined class names            | `cn()`                                                                                                                                                                                                     | string concatenation with conflicts                            |

New shared components must be stateless if they go into `@palim/ui`, and they must be documented with JSDoc on their props.

### 4.1 Buttons

The variant says how important an action is, not where it sits.

| Variant                     | Meaning                                                                            | Use for                                                                                                       | Examples                               |
| --------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `default` (primary, filled) | **The** main action of an area                                                     | Create/save/submit in a form or dialog, the "Add <Object>" button of a list page, run in the workflow toolbar | Create, Save, Run workflow, Sign in    |
| `outline`                   | Secondary action next to a primary one, or an action of equal weight among several | Cancel, Back, Undo, Edit, Retry/Rerun, secondary page actions, pagination, Log out                            | Cancel, Undo changes, Delete completed |
| `ghost`                     | Low-emphasis action in dense places                                                | Icon actions in rows and toolbars (via `IconAction`), copy buttons, close buttons, menu items                 | Copy URL, Edit (icon)                  |
| `destructive-outline`       | Starts a destructive action that is then confirmed                                 | Delete, Cancel run, Disable user, Delete all rows, as a text button                                           | Delete failed, Delete table            |
| `destructive` (filled)      | Carries out a destructive action                                                   | **Only** the confirm button in `AlertDialog` or an inline confirmation step                                   | Delete (in the dialog)                 |
| `secondary`                 | Not used in the core UI. Avoid.                                                    | —                                                                                                             | —                                      |
| `link`                      | Inline action inside running text                                                  | "or start a new chat"                                                                                         | —                                      |

Rules:

- **One primary per area.** A dialog footer, a form or a page header has at most one `default` button. The workflow toolbar shows this: in edit mode Save is primary (with Cancel), in view mode Run is primary (with Edit).
- **Order:** in footers, right-aligned, the secondary action first, the primary last (Cancel · Save). In page headers, the primary comes first on the left, then secondary actions.
- **Destructive actions:** the trigger is `destructive-outline`, or `IconAction tone="destructive"` in rows. The filled `destructive` only confirms. Never use `ghost` with red text for a destructive action.
- **Sizes:** `sm` is the standard inside the app (page header, forms, dialogs, toolbars). `xs` is for compact areas (step panel, inline editors, pagination); it brings its own smaller text, so never set the font size on the button. `default` is only for standalone screens (login, portal forms). `icon` only through `IconAction`, or for toolbar toggles with `aria-label`.
- **Adding inside a form** (a row, a field, an optional section): `variant="outline" size="xs"` with a leading `PlusIcon`, as wide as its text and left-aligned. Never full width: an outlined button over the whole width looks like an input. Several of them share one row (`flex flex-wrap gap-2`).
- **Icons in buttons:** optional, leading, 14px. The "Add <Object>" button always has `PlusIcon`.
- **Busy state:** disabled, with the label in progress form ("Saving…"). The width does not jump (`sm` has a min-width).

### 4.2 Badges

A badge is a short, non-interactive label: one to three words or one value. There are two kinds.

| Kind            | Purpose                                                                                                                       | Style                                                                                                  | Variants                                                                                                                                             |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Label badge** | State of a configured object, type/category, flag                                                                             | Sans, built-in `text-xs font-semibold`, no class overrides                                             | state: `success` / `destructive` / `warning-outline` / `outline` (neutral, e.g. untested); type and flag: `outline`; warning flag: `warning-outline` |
| **Value chip**  | A value from the data that the user would recognize or type: role, glob pattern, cron expression, skill, consumer, file event | `variant="secondary" class="font-mono font-normal"` (sans for values that are words, like file events) | always `secondary`; `default` only to mark one special value (role `admin`)                                                                          |

Rules:

- Never change a badge's font size (`text-[10px]`, `text-xs` overrides) or weight, except `font-mono font-normal` for value chips. Compact padding `px-1.5 py-0` is allowed for flags next to a name ("you", "Portal", "Built-in").
- Labels in badges are translated. Raw enum values (`workflow`, `bearer`, `stdio`) go through a translation or a label map.
- A badge with a warning (e.g. no auth) carries the explanation in `title` and `aria-label`.
- Counts in navigation and tabs are not badges: use the sidebar counter or `text-muted-foreground` next to the tab label.
- Not a badge: buttons, links, anything clickable. Use `Button size="xs" variant="outline"` instead.
- Colored type badges (queue and trigger colors from `automationStyle`) are the only place for colored outlines.

### 4.3 Status

- **Executions** (jobs, workflow runs, steps): `StatusDot` with a translated label next to it, or in `title` in dense rows. This covers the runs tab too.
- **Configured objects** (connection ok/error/untested, extension loaded/error/modified, MCP server reachable): a label badge with the state variant.
- An error message belonging to a state goes in a secondary line `text-xs text-destructive` with `truncate` + `title`, or in detail views in full.
- Colors follow the status meaning in [Color](#color).

## 5. Patterns

### 5.1 List page

Order from top to bottom:

1. Page actions in one row at the top left of the content (`flex gap-2`): the primary action first (`Button size="sm"` with a leading `PlusIcon`, e.g. "Add Webhook"), then secondary actions (`variant="outline"`). On a page with tabs, the actions of the active tab sit right-aligned in the tab row. The primary action button never changes into "Cancel".
2. Optional intro text: `text-sm text-muted-foreground`.
3. State, exactly one of:
   - Loading: `LoadingIndicator`
   - Error: `.error-card` with the message, plus a retry button where it makes sense
   - Empty: `text-sm text-muted-foreground`. Say what is missing, and if possible how to create it.
   - Data: `.responsive-cards` plus `.responsive-table`
4. Rows: the name in `font-medium`, the secondary line (description, slug, path) in `text-xs text-muted-foreground`, ids in `font-mono`. Actions come last in a column `text-center w-1`: `IconAction`s, then the `DeleteButton iconOnly`.
5. A row currently being edited or selected is highlighted with `bg-accent`.
6. A link to one object of the list (e.g. a workflow's trigger ref) is the page route plus its id, `/<page>/:ref` (`triggerRefHref` in `$lib/workflows/triggerRefLinks`). The list marks that row with `.linked-row` (a light yellow background) and scrolls to it, both via `revealLinked` (`$lib/workflows/graph/revealLinked`).

### 5.2 Create and edit

- Create and edit run in a **`Dialog`**, never as an inline card above the list. The list stays stable, and the user returns to it unchanged.
- Exceptions: editors that _are_ the page (workflow editor, step panel, settings forms) and single-field inline renames.
- Dialog footer, right-aligned: cancel (`outline`), then the primary action. Destructive actions in an edit dialog sit on the left (`destructive-outline`) and need a confirmation.
- Save is disabled while nothing has changed (`dirty`) and while saving. The button label changes to its progress form ("Saving…").
- Shortcuts: Escape closes, Ctrl/Cmd+S and Ctrl/Cmd+Enter save. `Dialog` provides both through `onClose`/`onSave`.
- The first field gets focus when the dialog opens (built into `Dialog`).
- "Duplicate" opens the create dialog prefilled with a copy.

### 5.3 Delete and other destructive actions

- Always confirm with `AlertDialog`. Its title names the object, its text names the consequence.
- Focus starts on Cancel (built in).
- Use `DeleteButton` for rows. In dense lists use `iconOnly`. A text trigger is `destructive-outline`, only the confirm button is filled (see [Buttons](#41-buttons)).
- If the server refuses, show its reason. Never fail silently.

### 5.4 Feedback

| Situation                                                                         | Pattern                                                                                                       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Action succeeded (saved, deleted, test ok)                                        | `toast.success()`, disappears after a few seconds. A copy button confirms in place (icon turns into a check). |
| Action failed (save, test, import)                                                | `toast.error()` with the server message; it stays until dismissed. Field errors also go inline at the field.  |
| Page or data could not be loaded                                                  | `.error-card` in place of the content, stays until a retry or reload                                          |
| Condition the user should know about (missing approval, missing auth, deprecated) | `.warning-banner` / `.warning-box`                                                                            |
| The user lacks a permission                                                       | `PermissionNotice`, see below                                                                                 |
| Long-running action                                                               | Button disabled with a progress label. Use `LoadingIndicator` for content areas.                              |

**Missing permissions.** Nobody should find out from a refused request that they may not do something.

- Hide actions the user may not perform (add, edit, delete, run), together with an action column that would be empty. If the edit dialog shows more than the list, a "Details" action (`EyeglassesIcon`) takes the place of Edit and opens the same dialog read-only. Do not disable them: a disabled button shows no tooltip.
- Keep controls that also show a state (`ToggleSwitch`, selects, settings forms), disabled.
- Put `PermissionNotice` with the permissions the actions need at the top of the page or tab. It names the missing ones and renders nothing for a user who has them all. In a chat card, a short line takes the place of the action.
- Check with `identity.can()` (extensions: `palim.user.can()`), using the same action and subject as the rule in `src/web/authorize.ts`. The server still decides, so show its reason if it refuses.

### 5.5 Forms

- Labels sit above fields (`space-y-1`), never only as a placeholder.
- Fields are full width inside dialogs and cards. Short fields (numbers, ports) may be narrower (`sm:w-1/2`).
- Mark required fields and validate before submitting. Show errors under the field in `text-xs text-destructive` and set `invalid` on the field.
- Server errors stay visible until the next change or submit.
- File fields upload each file as soon as it is picked, with a preview, progress, and remove per file, and "Try again" on a failed one (`FileField` in the portal). A file that is not accepted is named with the reason. Sending waits for the user: it is refused with a message while files are still uploading.
- Secrets are never shown in clear text after saving. Show a redacted state and offer to replace the value.
- Fields that are not the user's own login set `autocomplete="off"`, and secret fields set `autocomplete="new-password"`, so the browser does not fill in the operator's credentials.

### 5.6 Tabs within a page

- Use `Tabs` (underlined style: muted text, primary underline on the active tab).
- The selected tab is kept in `sessionStorage` through `PersistedTab` (`$lib/ui/persistedTab.svelte`), so returning to the page (Back, browser back, reload) restores it. A page that shows one of several objects keeps one key per object (e.g. per workflow).
- Actions for the active tab (e.g. "Add user") sit right of the tab row, never inside `TabsList`: wrap both in a bar with `border-b` and give the list `-mb-px`.

### 5.7 Detail and editor pages

- They have their own route, not a modal.
- Unsaved changes are visible: a dirty indicator next to save. Offer "undo changes" where the form has a saved baseline (`SettingsForm`).
- A toolbar holds save and run. Destructive actions sit apart and are confirmed.

### 5.8 Filters, search and pagination

- Filters sit in one row above the list. Use a native select per dimension, with the label in front. Active filters are kept in the URL or `sessionStorage`.
- Search is a text input with `MagnifyingGlassIcon`, filtering as you type. A search without hits shows "No match for …", not the empty state.
- Long lists (jobs) paginate below the table: first, previous, "Page x of y", next, last.

### 5.9 Card grid

- A grid of `Card`s instead of a table is allowed for collections where each item opens into its own view (data tables, extension catalog). Each card shows the name, a secondary line and a count badge, and the whole card is the link.

### 5.10 Status and progress

- Which indicator to use: see [Status](#43-status). Color is never the only signal.
- Live data (job lists, runs) updates in place without resetting scroll position or selection.

### 5.11 Card in chat

A card in chat shows one Palim object, or a proposal for one, inside the conversation so the user can check it and act on it without leaving the chat. Implementation: [ARCHITECTURE.md, Chat cards](ARCHITECTURE.md#chat-cards-present).

- The card spans the message width and uses `Card` with a header: the object type's icon, the object's name (identifiers in mono), and an "Open" `IconAction` that goes to the object's page.
- The body is a compact view of the object, not its full page. It shows the current state (loaded live, like a list row), the facts the user needs to decide on it, and at most one primary action plus a few secondary ones.
- Cards use the same states as a page: `LoadingIndicator`, then data. If the object is gone or not visible to the user, the card shows the stored summary in `text-sm text-muted-foreground` with "No longer available". It is not an error. The card has no "Open" action then, only a link to the parent object where there is one (a run's workflow).
- A proposal (schedule, connection, secret to set up) is a form inside the card, prefilled from the proposal and following [Forms](#55-forms). Its submit button says "Create". Nothing is created until the user submits.
- Secret fields in a card start empty and are never prefilled. Users enter secrets here, never as chat messages.
- Destructive or outward-facing actions are confirmed in the card with `AlertDialog`, like everywhere else.
- After an action the card shows the result in place (status changes, a "Created" state with a link) and does not disappear. Errors go to `toast.error()` and the card stays usable.
- Old cards stay live: scrolling up shows the object's current state, not the state when the agent showed it.

## 6. Core user workflows

| Workflow                      | Path                                                                                                                                                                                          | Pattern                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Chat with the agent           | Sidebar → Chat → conversation list → message input (Enter sends, Shift+Enter adds a line)                                                                                                     | full-height page                            |
| Build a workflow              | Ask Palim in chat, or add a JSON5 file under `workflows/`, then Workflows → open → graph editor → add steps → configure in the step panel → save → run (there is no create button on purpose) | editor page, approval banner                |
| Run a workflow and inspect it | Workflows → run (row action or toolbar) → run page with step status and logs → fix a step: edit action in its panel opens the editor on that step                                             | detail page, live status                    |
| Automate with triggers        | Schedules / Webhooks / File watchers → New → dialog → enable                                                                                                                                  | list page + dialog                          |
| Connect a service             | Connections → New → type → credentials/OAuth → test                                                                                                                                           | list page + dialog, test feedback via toast |
| Add tools                     | MCP servers → New / import → test                                                                                                                                                             | list page + dialog                          |
| Manage access                 | Users → users/roles tabs → dialog                                                                                                                                                             | list page + dialog                          |
| Configure                     | Settings → tabs (model, ...) → form with save/undo                                                                                                                                            | settings form                               |
| Extend                        | Extension hub → catalog / sources → install, update                                                                                                                                           | extension page with the same patterns       |
| End user (portal)             | Inbox → task → form → submit; launcher → start workflow → page of the request (status, messages, next task)                                                                                   | portal, same tokens and kit                 |

## 7. Accessibility

- Every interactive element is reachable by keyboard and shows a visible focus ring (`focus-visible:ring-2 focus-visible:ring-ring`).
- Icon-only controls have an accessible name (`IconAction` or `aria-label`).
- Dialogs use `role="dialog"`, `aria-modal` and a labelled title, close on Escape and on a click on the backdrop (pressed and released there, so a text selection that ends outside keeps the dialog open), and set focus on open. This is built into `Dialog`/`AlertDialog`.
- Errors that come from an action use `role="alert"`. `Toaster` gives success and info toasts `role="status"` and error toasts `role="alert"`. In the portal on phones they sit below the header, because the navigation and the pinned send button are at the bottom.
- Never rely on color alone. Pair status colors with text, an icon or a tooltip.
- Text contrast follows the tokens. Check light mode for amber/green text (see `.warning-text`).
- Use a native `title` only as a supplement (truncated text, collapsed sidebar). Information that matters needs a visible place or `InfoTip`.

## 8. Text and language

- No hardcoded UI strings. Keys go in `frontend/src/locales/{en,de}.json` (portal and extensions: their own `locales/`).
- German uses "du". Use the same verbs throughout: Bearbeiten/Edit, Löschen/Delete, Speichern/Save, Abbrechen/Cancel. Create buttons say "Add <Object>" in Title Case ("Add Webhook", "Add MCP Server"), in German "<Objekt> hinzufügen". The submit button in a create dialog says "Create" ("Anlegen"), in an edit dialog "Save" ("Speichern").
- Button labels are verbs ("Save", "Run", "Test"), not "OK".
- Empty states say what is missing ("No webhooks yet").
- Dates and numbers go through `i18n.format` / `activeFormat()`, never `toLocaleString`.
- Layouts must survive German text, which is about 30% longer. Use `truncate` with `title` rather than overflow.

## 9. Portal and extensions

- **Portal**: same tokens (`tokens.css`) and semantic classes (`semantic.css`), same kit through `$lib`. The audience is end users: fewer, larger actions, no technical ids, plain-language errors.
- **Extension pages**: import only from `@palim/ui` and follow these rules exactly. An extension page should be indistinguishable from a core page. Confirm with `palim.confirm`, give transient feedback with `palim.notify`. Both are rendered by the host with the same components as core pages.

## 10. Checklist for a new page or change

- [ ] No own `h1`. The shell renders the title.
- [ ] Loading, error, empty and data states.
- [ ] Kit components instead of raw `button`/`input`/`select`/modal.
- [ ] One primary button per area. Destructive triggers are outline, only confirmations are filled.
- [ ] Badges: label badge or value chip, no size or weight overrides, translated.
- [ ] Identifiers and paths in mono. Background only for values to copy, with a copy action.
- [ ] Create/edit in a `Dialog`, delete via `DeleteButton`/`AlertDialog`.
- [ ] Tried as a user without the permission: actions hidden, controls disabled, `PermissionNotice` shown.
- [ ] Feedback via toast (transient) or `.error-card` (persistent).
- [ ] Tokens or semantic classes, no raw colors. Dark mode checked.
- [ ] No text smaller than `text-xs` outside dense visuals.
- [ ] Keyboard, focus ring, accessible names.
- [ ] All strings in `en.json` and `de.json`. Checked with German text.
- [ ] Mobile width: cards or hidden columns.
