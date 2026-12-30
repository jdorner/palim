/**
 * Recreates the documentation screenshots.
 *
 * Starts the isolated demo instance (see `demoInstance.ts`), seeds it with
 * the demo data (`seed.ts`), captures every entry of `shots.ts` in BrowserOS
 * (`browser.ts`) and writes the PNGs to `docs-site/src/assets/screenshots/`.
 *
 * Usage, from `docs-site/`:
 *
 *   bun run screenshots                 # all screenshots
 *   bun run screenshots --only chat     # one screenshot (repeatable)
 *   bun run screenshots --keep          # seed, capture, then keep the demo running to look around
 *
 * The `quickstart-*` and `error-reports-*` screenshots play the quickstart
 * tutorial and the error report recipe in the chat first, which adds several
 * minutes each; without them those parts are skipped.
 *
 * Needs a running BrowserOS, a built `frontend/dist` and the LLM endpoint
 * (`PALIM_DEMO_LLM_URL`, default llama-swap on localhost:11434).
 *
 * @module
 */

import path from "node:path";
import { parseArgs } from "node:util";
import { type Region, withCapturePage } from "./browser";
import { demoSettings, startDemo } from "./demoInstance";
import { prepareWorkDir, seed } from "./seed";
import { SHOTS } from "./shots";

/** Where the screenshots go. */
const OUT_DIR = path.resolve(import.meta.dir, "../../src/assets/screenshots");

/** Viewport every screenshot is taken at, in CSS pixels (captured at 2x). */
const VIEWPORT = { width: 1280, height: 800, scale: 2 };

const { values } = parseArgs({
  args: Bun.argv.slice(2),
  options: {
    only: { type: "string", multiple: true },
    keep: { type: "boolean", default: false },
  },
});

const shots = values.only?.length ? SHOTS.filter((s) => values.only?.includes(s.name)) : SHOTS;
const unknown = (values.only ?? []).filter((n) => !SHOTS.some((s) => s.name === n));
if (unknown.length > 0) {
  console.error(`Unknown screenshot(s): ${unknown.join(", ")}. Known: ${SHOTS.map((s) => s.name).join(", ")}`);
  process.exit(1);
}

const settings = demoSettings();
const palimLog: string[] = [];
console.log(`Starting the demo instance in ${settings.dir} on port ${settings.port} …`);
const demo = await startDemo(settings, { prepareWorkDir, log: (chunk) => palimLog.push(chunk) }).catch((err) => {
  console.error(palimLog.join(""));
  throw err;
});

const failed: string[] = [];
try {
  const data = await seed(demo, (line) => console.log(line), {
    quickstart: shots.some((s) => s.quickstart),
    errorReports: shots.some((s) => s.errorReports),
  });
  await withCapturePage(
    {
      ...VIEWPORT,
      origin: demo.origin,
      localStorage: {
        theme: "light",
        auth_token: demo.token,
        // The collapsed navigation leaves more width to the page, so text stays
        // larger once the image is scaled down to the docs' content column.
        app_settings: JSON.stringify({ thinkingExpanded: false, sidebarCollapsed: true }),
      },
    },
    async (page) => {
      for (const shot of shots) {
        try {
          await shot.before?.(demo, data, (line) => console.log(line));
          await page.setHeight(shot.height ?? VIEWPORT.height);
          // The UI routes by hash: /#/workflows.
          await page.goto(`${demo.origin}/#${shot.path(data)}`, shot.waitFor);
          await shot.prepare?.(page);
          const file = path.join(OUT_DIR, `${shot.name}.png`);
          const region = shot.region ? await page.evaluate<Region | null>(shot.region) : undefined;
          if (region === null) throw new Error("The region to capture was not found");
          await Bun.write(file, await page.screenshot(region));
          console.log(`  ✓ ${path.relative(process.cwd(), file)}`);
        } catch (err) {
          // Keep the old image and go on: one broken shot should not block the rest.
          failed.push(shot.name);
          console.error(`  ✗ ${shot.name}: ${err instanceof Error ? err.message : err}`);
        }
      }
    },
  );
  // The quickstart and error report pages quote the result files: print them to copy from.
  for (const [file, text] of Object.entries({ ...data.quickstart?.files, ...data.errorReports?.files })) {
    console.log(`\n--- ${file}\n${text}`);
  }
  if (values.keep) {
    console.log(`\nDemo running at ${demo.origin} (log in with this token in localStorage.auth_token):`);
    console.log(demo.token);
    console.log(`Seeded: ${JSON.stringify(data)}`);
    console.log("Press Ctrl-C to stop.");
    await new Promise<void>((resolve) => process.on("SIGINT", () => resolve()));
  }
} catch (err) {
  console.error(palimLog.join("").split("\n").slice(-40).join("\n"));
  throw err;
} finally {
  await demo.stop();
}
if (failed.length > 0) {
  console.error(`\n${failed.length} screenshot(s) failed: ${failed.join(", ")}`);
  process.exit(1);
}
