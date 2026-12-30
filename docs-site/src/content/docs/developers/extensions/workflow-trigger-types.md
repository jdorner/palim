---
title: Custom Workflow Trigger Types
description: Offer events an extension detects as workflow triggers, with a payload schema, docs for the agent, and optional refs.
sidebar:
  label: Workflow Trigger Types
  order: 7
---

An extension that detects events of its own (a new extension version, a new feed item, ...) can offer them as a workflow trigger. Workflows pick the type as `trigger.type`; the extension starts them with `ctx.triggerTypes.fire()`. No setting in the extension is needed to connect a workflow, and any number of workflows can use the same trigger type.

## Registering and Firing

```typescript
import { Type } from "@sinclair/typebox";

async initialize(ctx) {
  ctx.triggerTypes.register("extension-update", {
    label: "Extension update",
    description: "Fires when the hub finds new extension versions.",
    icon: "PlugIcon", // one of STEP_ICON_NAMES
    outputSchema: Type.Object({
      updates: Type.Array(Type.Object({ name: Type.String(), version: Type.String() })),
    }),
    docs: "Fires once per check that finds new versions. `updates` lists them.",
  });

  // later, when the event happens:
  const runs = await ctx.triggerTypes.fire("extension-update", { updates });
  ctx.log.info(`Started ${runs.length} workflow run(s)`);
}
```

- **Names** use lowercase letters, digits, and dashes, and are global: `register()` throws on a name another extension registered or on a built-in type (`manual`, `webhook`, `schedule`, `filewatcher`, `portal`).
- **`fire()`** starts every workflow with this trigger type that is [approved](/reference/workflows/definitions/#approval) and has its automatic starts on. A workflow that fails to start is logged and skipped; the others still start. It throws when the type is not registered by the calling extension or the workflows extension is not running. Runs are attributed to `options.initiatorUserId`, else to the user of the job or request `fire()` runs in, else to nobody. That decides only who sees the results (that user and admins), not what the run may do.
- **`outputSchema`** describes `{{trigger.payload}}`: the editor completes and checks `{{trigger.payload.<field>}}` against it. A workflow may still declare its own `trigger.outputSchema`, which then wins.
- **`docs`** (Markdown, English only) is shown by the sandbox `workflow trigger-types <type>` command, so the agent learns when the trigger fires and what the payload holds.
- **Lifecycle:** the registration is removed when the extension is disabled. Its workflows stay loaded and editable, show a warning ("not registered by any active extension"), and do not start until the extension is enabled again.

## Refs

By default a trigger type takes no `trigger.ref`: every workflow of the type starts. When the events belong to named sources (feeds, accounts, ...), declare `refs`. A workflow must then name one, and `fire()` needs a `ref` and starts only the matching workflows:

```typescript
ctx.triggerTypes.register("feed-item", {
  label: "Feed item",
  outputSchema: Type.Object({ title: Type.String(), link: Type.String() }),
  refs: () => listFeeds().map((f) => f.slug),
});

await ctx.triggerTypes.fire("feed-item", item, { ref: feed.slug });
```

`refs()` (sync or async) feeds the ref dropdown in the trigger panel and the save-time check. When it throws, refs of the type are treated as unknown and not checked.

### Pausing

Workflows can't be switched off in the editor, so an extension that lets users pause its trigger (e.g. a setting) should tell them: `pausedReason()` returns why the trigger is currently not fired, or `null`. The reason is shown as a warning on every workflow of the type. It is informational only; the extension pauses by not calling `fire()`.

```typescript
ctx.triggerTypes.register("extension-update", {
  label: "Extension update",
  pausedReason: () =>
    ctx.config.get<boolean>("NOTIFY_UPDATES", true) ? null : "Update notifications are off in the Extension Hub settings",
});
```

## Frontend Rendering

Registered trigger types appear in the trigger type picker of the workflow editor (with label, description, and icon), on the trigger node, and in the workflow list. A type without a registered icon gets a generic bell, and the workflow list colors it like the extension's navigation icon (`iconColor`). Translate the label and description through `triggers.<type>.label` / `.description` in the extension's catalogs (see [Translations](/developers/extensions/extension-ui/#manifest-and-schema-metadata)).

## See Also

- [Custom Workflow Step Types](/developers/extensions/workflow-step-types/) - adding new node types to the workflow graph
- [ExtensionContext API](/developers/extensions/extension-context/#trigger-types-ctxtriggertypes) - the `ctx.triggerTypes` methods
