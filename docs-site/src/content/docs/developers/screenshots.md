---
title: Documentation Screenshots
description: How the UI screenshots in these docs are made, and how to refresh them after a UI change.
---

The UI screenshots in this documentation are generated, not taken by hand.
One command starts a throwaway Palim with invented demo data, opens each page
in BrowserOS and saves the images. After a UI
change you run it again and commit the new images.

## Refresh the screenshots

```bash
cd frontend && bun run build    # the screenshots show the built UI
cd ../docs-site
bun run screenshots             # all screenshots
bun run screenshots --only chat # just one (repeat --only for more)
```

The images land in `docs-site/src/assets/screenshots/<name>.png`. Check them
with `git diff --stat` and an image viewer before committing.

A full run takes a few minutes. Most of that is the model answering the
demo chat and running the demo workflows.

The `quickstart-*` screenshots play the [Quickstart](/start/quickstart/) in
the demo first: they enable web-fetch, send the tutorial's chat messages
(`QUICKSTART_MESSAGES` in `seed.ts`, kept word for word in step with the
page), and run the workflow the chat wrote. That adds several minutes and
needs internet access, so a run without those screenshots skips it. The run
prints the file the workflow wrote, for the example on the Quickstart page.
If the chat writes no workflow, the run fails; `--keep` lets you read the
chat in the demo to see why.

### What it needs

- **BrowserOS** running. The script finds its DevTools port in
  `~/.config/browser-claw/.browseros/config.json`; set `BROWSEROS_CDP_URL`
  (e.g. `http://127.0.0.1:9118`) or `BROWSEROS_CONFIG` if yours lives elsewhere.
- **An OpenAI-compatible LLM endpoint.** The chat and the agent steps need a
  real model.
- **Port 3100 free** for the demo instance.

| Variable             | Default                     | Meaning                                    |
| -------------------- | --------------------------- | ------------------------------------------ |
| `PALIM_DEMO_DIR`     | `~/palim-demo`              | Demo data, work dir and home (wiped on start) |
| `PALIM_DEMO_PORT`    | `3100`                      | Port of the demo instance                  |
| `PALIM_DEMO_LLM_URL` | `http://localhost:11434/v1` | LLM endpoint                               |
| `PALIM_DEMO_LLM_KEY` | `sk-local`                  | API key for it                             |
| `PALIM_DEMO_MODEL`   | `q4-moe-gufo`               | Default model of the demo                  |

`bun run screenshots --keep` leaves the demo running after the capture and
prints its admin token, so you can look around while you work on a new
screenshot. Stop it with Ctrl-C.

## How it works

The script lives in `docs-site/scripts/screenshots/`:

| File              | Role                                                                    |
| ----------------- | ----------------------------------------------------------------------- |
| `index.ts`        | Entry point: start, seed, capture, stop                                 |
| `demoInstance.ts` | Starts Palim on its own data dir, work dir, port and admin password     |
| `seed.ts`, `demo/`| Demo workflows (JSON5 files), plus a chat and runs made through the API |
| `browser.ts`      | Captures pages in BrowserOS over the Chrome DevTools Protocol            |
| `shots.ts`        | The list of screenshots                                                 |

**Nothing private gets in.** The demo instance gets an environment built from
scratch. It reads no `.env` and has its own `DATA_DIR`, `AGENT_WORK_DIR` and
`HOME` under `PALIM_DEMO_DIR`. Every run wipes that folder first, so each run
starts from the same demo data. Only the LLM endpoint is shared with your own
setup. In BrowserOS, each run opens a fresh isolated browser context, like an
incognito window, so no cookies or sign-ins from the BrowserOS profile reach
the page. The context closes when the run ends.

**Every screenshot looks the same way:** a 1280 × 800 viewport captured at 2×,
light theme, English UI (`en-US`), the UTC time zone, and Palim's navigation
collapsed to icons.

**Keep them legible.** The docs' content column is 720 px wide, so a whole
1280 px window shrinks to just over half its size and the UI text becomes hard
to read. Readers can click an image to see it at full size (the
`starlight-image-zoom` plugin), but the image in the page should be readable
too:

- When the image is about one part of the page, such as a panel, a dialog or a
  table, capture only that part with `region`. A region up to 720 px wide
  appears at the size it has in the app: `src/plugins/rehypeScreenshotSize.mjs`
  shows every image under `assets/screenshots/` at half its pixel size, with a
  1× and a 2× variant for high-density screens.
- Keep the whole window for overviews, where the reader needs to see where
  things are.
- Do not make the viewport narrower: below 1280 px the UI switches to its
  narrow layout and hides toolbar buttons in a menu. A taller viewport
  (`height`) is fine when a region needs more room.

Text written by the model differs between runs, but the layout does not.

## Add a screenshot

1. Add an entry to `SHOTS` in `shots.ts`: a `name`, the page `path`, and a
   `waitFor` CSS selector that exists only once the page shows what the image is
   about. Use `prepare` for steps after loading, such as opening a panel, and
   `region` to capture only part of the page: a page expression that returns
   `{ x, y, width, height }`. `elementRegion(selector)` and
   `STEP_PANEL_REGION` cover the common cases.
2. If the page needs data the demo does not have yet, add it in `seed.ts`
   (through the API) or as a file under `demo/`. Never copy real data in.
3. Run `bun run screenshots --only <name>`.
4. Embed the image with a relative path, so Astro optimizes it:

   ```md
   ![The workflow editor](../../../assets/screenshots/workflow-editor.png)
   ```

   The path is relative to the Markdown file, so a page one folder deeper needs
   one more `../`.
