/**
 * Collects what the reference pages describe exactly as a running Palim
 * serves it: the workflow step types, the trigger types extensions register,
 * and every bundled extension with its settings schema.
 *
 * Starts Palim as a child process in throwaway directories, against a stub
 * OpenAI-compatible endpoint (Palim needs one to boot, the docs need no
 * model), enables the built-in optional extensions, and reads
 * `GET /api/extensions`, `GET /ext/workflows/meta/step-types` and
 * `GET /ext/workflows/meta/trigger-types`. Nothing from the user's `.env` or
 * data is used: the child runs in a temp directory with its own environment.
 *
 * @module
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { StepTypeInfo, TriggerTypeInfo } from "../../shared/extensions";

/** Repository root (this file is `docs-site/scripts/collectReference.ts`). */
const REPO_ROOT = path.resolve(import.meta.dir, "../..");

/** How long Palim may take to start before collection gives up. */
const BOOT_TIMEOUT_MS = 60_000;

/** A step type plus whether it comes from an optional (non-core) extension. */
export interface CollectedStepType extends StepTypeInfo {
  /** True when the owning extension is optional (off until an admin enables it). */
  optional: boolean;
}

/** A bundled extension as `GET /api/extensions` lists it. */
export interface CollectedExtension {
  /** Manifest name, e.g. `converter`. */
  name: string;
  /** Manifest description. */
  description: string;
  /** True for core extensions, which are always on. */
  core: boolean;
  /** The settings JSON Schema, or null when the extension has no settings. */
  settingsSchema: Record<string, unknown> | null;
}

/** What {@link collectReference} returns. */
export interface ReferenceCollection {
  stepTypes: CollectedStepType[];
  /** Trigger types registered by extensions (the built-in ones are not included). */
  triggerTypes: TriggerTypeInfo[];
  /** Every bundled extension, sorted by name. */
  extensions: CollectedExtension[];
  /** Optional extensions that could not be enabled, with the reason. */
  skipped: { name: string; reason: string }[];
}

/**
 * Picks a free TCP port by binding to port 0.
 *
 * @returns A port that was free a moment ago
 */
function freePort(): number {
  const server = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = server;
  server.stop(true);
  if (port === undefined) throw new Error("Could not pick a free port");
  return port;
}

/**
 * Waits until Palim answers its health check.
 *
 * @param origin - Palim's origin
 * @param child - The Palim process, to fail fast when it exits
 * @throws When Palim exits or does not become healthy in time
 */
async function waitForHealth(origin: string, child: Bun.Subprocess): Promise<void> {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Palim exited during startup (code ${child.exitCode})`);
    const ok = await fetch(`${origin}/health`)
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) return;
    await Bun.sleep(250);
  }
  throw new Error(`Palim did not start within ${BOOT_TIMEOUT_MS / 1000} s`);
}

/**
 * Boots Palim, enables its optional built-in extensions, and returns the step
 * types, trigger types and extensions it then serves.
 *
 * @param options.log - Receives Palim's output, for troubleshooting
 * @returns The collected reference data and the optional extensions that stayed off
 * @throws When Palim does not start or an API call fails
 */
export async function collectReference(options: { log?: (line: string) => void } = {}): Promise<ReferenceCollection> {
  const tmp = mkdtempSync(path.join(tmpdir(), "palim-docs-"));
  // Palim serves the operator UI from `frontend/dist` below its working
  // directory; the API works with an empty one.
  mkdirSync(path.join(tmp, "frontend/dist"), { recursive: true });
  const llm = Bun.serve({
    port: 0,
    fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.endsWith("/models")) {
        return Response.json({ object: "list", data: [{ id: "docs-model", object: "model", owned_by: "docs" }] });
      }
      return new Response("not found", { status: 404 });
    },
  });
  const port = freePort();
  const origin = `http://127.0.0.1:${port}`;
  const password = crypto.randomUUID();

  const child = Bun.spawn(["bun", path.join(REPO_ROOT, "src/main.ts")], {
    cwd: tmp,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: tmp,
      NODE_ENV: "production",
      WEB_HOST: "127.0.0.1",
      WEB_PORT: String(port),
      DATA_DIR: path.join(tmp, "data"),
      AGENT_WORK_DIR: path.join(tmp, "work"),
      OPENAI_API_BASE_URL: `http://127.0.0.1:${llm.port}/v1`,
      OPENAI_API_KEY: "docs",
      OPENAI_DEFAULT_MODEL: "docs-model",
      AUTH_ADMIN_USER: "admin",
      AUTH_ADMIN_PASSWORD: password,
      HITL_ENABLED: "true",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) options.log?.(new TextDecoder().decode(chunk));
  };
  void pump(child.stdout);
  void pump(child.stderr);

  try {
    await waitForHealth(origin, child);
    const login = await fetch(`${origin}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password }),
    });
    if (!login.ok) throw new Error(`Login failed: HTTP ${login.status}`);
    const { token } = (await login.json()) as { token: string };
    const api = (p: string, init: RequestInit = {}) =>
      fetch(`${origin}${p}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...init.headers },
      });

    const extRes = await api("/api/extensions");
    if (!extRes.ok) throw new Error(`GET /api/extensions: HTTP ${extRes.status}`);
    const extensions = (await extRes.json()) as (CollectedExtension & { enabled?: boolean; source?: string })[];
    const optional = new Set(extensions.filter((e) => !e.core).map((e) => e.name));

    const skipped: ReferenceCollection["skipped"] = [];
    for (const ext of extensions) {
      if (ext.core || ext.enabled) continue;
      const res = await api(`/api/extensions/${encodeURIComponent(ext.name)}`, {
        method: "PUT",
        body: JSON.stringify({ enabled: true }),
      });
      if (!res.ok) {
        const reason = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`;
        skipped.push({ name: ext.name, reason });
      }
    }

    const stRes = await api("/ext/workflows/meta/step-types");
    if (!stRes.ok) throw new Error(`GET /ext/workflows/meta/step-types: HTTP ${stRes.status}`);
    const stepTypes = ((await stRes.json()) as StepTypeInfo[]).map((st) => ({
      ...st,
      optional: optional.has(st.extensionName),
    }));
    const ttRes = await api("/ext/workflows/meta/trigger-types");
    if (!ttRes.ok) throw new Error(`GET /ext/workflows/meta/trigger-types: HTTP ${ttRes.status}`);
    const triggerTypes = (await ttRes.json()) as TriggerTypeInfo[];

    // Only what ships with Palim: an extension the throwaway data dir picked
    // up from elsewhere would not belong in the docs.
    const bundled = extensions
      .filter((e) => e.source !== "external")
      .map(({ name, description, core, settingsSchema }) => ({
        name,
        description: description ?? "",
        core: core ?? false,
        settingsSchema: settingsSchema ?? null,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { stepTypes, triggerTypes, extensions: bundled, skipped };
  } finally {
    child.kill();
    await child.exited;
    llm.stop(true);
    rmSync(tmp, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const lines: string[] = [];
  const result = await collectReference({ log: (l) => lines.push(l) }).catch((err) => {
    console.error(lines.join(""));
    throw err;
  });
  for (const st of result.stepTypes) {
    console.log(
      `${st.extensionName.padEnd(16)} ${st.type.padEnd(20)} ${st.optional ? "optional" : "core    "} docs=${st.docs?.length ?? "-"} config=${st.configSchema ? "y" : "-"} out=${st.outputSchema ? "y" : "-"} ${st.label}`,
    );
  }
  for (const tt of result.triggerTypes) console.log(`trigger ${tt.extensionName.padEnd(16)} ${tt.type} ${tt.label}`);
  for (const ext of result.extensions) {
    const keys = Object.keys((ext.settingsSchema?.properties as object | undefined) ?? {});
    console.log(`ext ${ext.name.padEnd(16)} ${ext.core ? "core" : "    "} settings=${keys.join(",") || "-"}`);
  }
  console.log("skipped:", result.skipped);
}
