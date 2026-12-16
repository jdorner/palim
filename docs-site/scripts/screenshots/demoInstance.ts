/**
 * Starts the isolated Palim demo instance the documentation screenshots are
 * taken from.
 *
 * The instance never sees the user's own Palim: it gets its own `DATA_DIR`,
 * `AGENT_WORK_DIR`, port and admin password, and runs with an environment
 * built from scratch (no `.env` is read, the working directory holds none).
 * Its data is wiped on every start, so every screenshot run begins from the
 * same seeded state. Only the LLM endpoint is shared with the user's setup,
 * because chat and agent steps need a real model.
 *
 * @module
 */

import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/** Repository root (this file is `docs-site/scripts/screenshots/demoInstance.ts`). */
export const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

/** How long Palim may take to start. */
const BOOT_TIMEOUT_MS = 60_000;

/** Settings of the demo instance, each overridable through the environment. */
export interface DemoSettings {
  /** Root folder holding the demo's data, work dir and home (`PALIM_DEMO_DIR`). */
  dir: string;
  /** Port Palim listens on (`PALIM_DEMO_PORT`). */
  port: number;
  /** OpenAI-compatible endpoint (`PALIM_DEMO_LLM_URL`). */
  llmUrl: string;
  /** API key for that endpoint (`PALIM_DEMO_LLM_KEY`). */
  llmKey: string;
  /** Default model (`PALIM_DEMO_MODEL`). */
  model: string;
}

/**
 * Reads the demo settings from the environment, with the defaults the
 * screenshots were made with.
 *
 * @returns The settings
 * @throws When `PALIM_DEMO_PORT` is not a port number
 */
export function demoSettings(): DemoSettings {
  const port = Number.parseInt(process.env.PALIM_DEMO_PORT ?? "3100", 10);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PALIM_DEMO_PORT: ${process.env.PALIM_DEMO_PORT}`);
  }
  return {
    dir: path.resolve(process.env.PALIM_DEMO_DIR ?? path.join(homedir(), "palim-demo")),
    port,
    llmUrl: process.env.PALIM_DEMO_LLM_URL ?? "http://localhost:11434/v1",
    llmKey: process.env.PALIM_DEMO_LLM_KEY ?? "sk-local",
    model: process.env.PALIM_DEMO_MODEL ?? "q4-moe-gufo",
  };
}

/** A running demo instance. */
export interface DemoInstance {
  /** Origin the UI and API are served at. */
  origin: string;
  /** The demo's root folder (`PALIM_DEMO_DIR`). */
  dir: string;
  /** The demo's agent work directory. */
  workDir: string;
  /** Admin bearer token. */
  token: string;
  /**
   * Calls the API as the admin.
   *
   * @param p - Path below the origin, e.g. `/api/chat`
   * @param init - Fetch options; a JSON body is sent as such
   * @returns The response
   */
  api(p: string, init?: RequestInit): Promise<Response>;
  /** Stops Palim. */
  stop(): Promise<void>;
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
 * Wipes the demo folder, lets the caller fill the fresh work directory, and
 * starts Palim on it.
 *
 * @param settings - Where and how to run
 * @param options.prepareWorkDir - Fills the empty work directory before Palim starts
 * @param options.log - Receives Palim's output
 * @returns The running instance, logged in as admin
 * @throws When the port is taken, the folder is unsafe to wipe, or Palim does not start
 */
export async function startDemo(
  settings: DemoSettings,
  options: { prepareWorkDir?: (workDir: string) => Promise<void>; log?: (chunk: string) => void } = {},
): Promise<DemoInstance> {
  const { dir, port } = settings;
  // The folder is deleted below: refuse anything that could hold real data.
  const home = homedir();
  if (dir === home || dir === "/" || REPO_ROOT.startsWith(`${dir}${path.sep}`) || dir === REPO_ROOT) {
    throw new Error(`Refusing to use ${dir} as the demo folder`);
  }
  const origin = `http://127.0.0.1:${port}`;
  const taken = await fetch(`${origin}/health`)
    .then(() => true)
    .catch(() => false);
  if (taken) throw new Error(`Port ${port} is already in use (an earlier demo still running?). Set PALIM_DEMO_PORT.`);

  rmSync(dir, { recursive: true, force: true });
  const dataDir = path.join(dir, "data");
  const workDir = path.join(dir, "work");
  const homeDir = path.join(dir, "home");
  for (const d of [dataDir, workDir, homeDir, path.join(dir, "frontend")]) mkdirSync(d, { recursive: true });
  // Palim serves the operator UI from `./frontend/dist`, relative to its working directory.
  symlinkSync(path.join(REPO_ROOT, "frontend/dist"), path.join(dir, "frontend/dist"));
  if (!(await Bun.file(path.join(REPO_ROOT, "frontend/dist/index.html")).exists())) {
    throw new Error("frontend/dist is missing: run `cd frontend && bun run build` first");
  }
  await options.prepareWorkDir?.(workDir);

  const password = crypto.randomUUID();
  const child = Bun.spawn(["bun", path.join(REPO_ROOT, "src/main.ts")], {
    cwd: dir,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: homeDir,
      NODE_ENV: "production",
      TZ: "UTC",
      WEB_HOST: "127.0.0.1",
      WEB_PORT: String(port),
      DATA_DIR: dataDir,
      AGENT_WORK_DIR: workDir,
      OPENAI_API_BASE_URL: settings.llmUrl,
      OPENAI_API_KEY: settings.llmKey,
      OPENAI_DEFAULT_MODEL: settings.model,
      AUTH_ADMIN_USER: "admin",
      AUTH_ADMIN_PASSWORD: password,
      SECRETS_MASTER_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) options.log?.(new TextDecoder().decode(chunk));
  };
  void pump(child.stdout);
  void pump(child.stderr);

  const stop = async () => {
    child.kill();
    await child.exited;
  };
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
    return { origin, dir, workDir, token, api, stop };
  } catch (err) {
    await stop();
    throw err;
  }
}
