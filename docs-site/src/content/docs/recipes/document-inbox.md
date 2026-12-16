---
title: Using the Inbox
description: Turn PDFs and images into markdown by dropping them into a watched folder.
---

Palim can watch a folder and automatically process any file you drop into it.
The most common use is converting documents (PDFs and images) into readable
markdown using a vision model.

"Inbox" is just a convention, a folder you watch and a workflow that reacts to
new files. It is not created for you, so this guide walks through setting it up
from scratch.

## How it works

Palim does all its file work inside its **working directory**. A file watcher
keeps an eye on a folder inside that directory and emits an event when a new
file appears. A workflow listens for that event, runs the file through the
converter (which uses a vision model to extract text), and writes the result
wherever you tell it to, by convention an `outbox/` folder.

```
<work dir>/
  inbox/     <- you drop files here
  outbox/    <- the workflow writes results here
```

:::note[The working directory is configurable]
The working directory is set by `AGENT_WORK_DIR` and defaults to `.work/`. You
can point it anywhere by setting that variable in your `.env`. Everything below
is relative to whatever you chose. Palim cannot read or write outside this
folder.
:::

## Set it up

### 1. Create the inbox and outbox folders

Neither folder exists by default. Create them inside your working directory:

```bash
mkdir -p .work/inbox .work/outbox
```

If you changed `AGENT_WORK_DIR`, use that path instead of `.work`.

Also make sure the **converter** extension is enabled under **Settings >
Extensions**; the conversion step relies on it.

### 2. Set up the watcher and workflow

You need two things: a **file watcher** that fires when a file lands in `inbox/`,
and a **workflow** that reacts to it and does the conversion. Pick whichever path
suits you.

#### Option A: Let Palim set it up

Palim can create both the file watcher and the workflow for you. Open **Chat**
and describe what you want, including the watcher:

```
Create a file watcher on the `inbox` folder that reacts to new `*.pdf`, `*.png`,
and `*.jpg` files, and a workflow triggered by that watcher that converts each
new file to markdown and writes the result into `outbox/` with the same base
filename.
```

Palim creates the watcher registration and writes the workflow file, then you can
review both on the **File Watchers** and **Workflows** pages.

#### Option B: Do it yourself

**Add the file watcher.** Open the **File Watchers** page in the web UI and
create a watcher:

- **Path**: `inbox` (relative to the working directory)
- **Patterns**: the file types to react to, for example `*.pdf`, `*.png`,
  `*.jpg`
- **Events**: `new` (fire when a file is added)

Give it a memorable slug like `inbox`; the workflow references it by that slug.

**Write the workflow.** Workflows are JSON5 files in `<work dir>/workflows/` and
are picked up automatically (the **Workflows** page shows and runs them, but does
not create them). Save this as `<work dir>/workflows/inbox-ocr.json5`:

```json5
{
  name: "inbox-ocr",
  description: "Convert files dropped into inbox/ to markdown in outbox/",
  // `ref` must match the file watcher slug you created above.
  trigger: {
    type: "filewatcher",
    ref: "inbox",
  },
  steps: {
    // A single agent step. The converter skill provides the `convert`
    // command inside the agent's sandbox; the file tools write the result.
    convert: {
      type: "agent",
      skills: ["converter"],
      prompt: "A new file arrived at {{trigger.payload.filename}}. Run `convert` on it to extract the text as markdown, then save the result into the outbox/ folder using the same base filename with a .md extension.",
    },
  },
  // No edges: a single step is its own root.
  edges: [],
}
```

The `{{trigger.payload.filename}}` placeholder is filled in with the path of the
file that appeared (relative to the working directory, e.g. `inbox/scan.pdf`).

### 3. Try it

1. Make sure Palim is running (`bun run start`).
2. Copy a PDF or image into your `inbox/` folder.
3. Watch the **Jobs** page. A new job appears and moves through its stages.
4. When it finishes, look in `outbox/` for the extracted markdown.

:::note
Conversion quality depends on the vision model you configured. Clear scans and
screenshots work best.
:::

## Beyond documents

The inbox is just one file watcher. You can point watchers at other folders and
connect them to different workflows, so a new file can kick off any multi-step
automation you like. See [Triggers](/guide/triggers/) for
the other ways to start a workflow.
