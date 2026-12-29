import assert from "node:assert";
import { existsSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import path, { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const PROJECT_DIR = path.resolve(__dirname, "..");

/** Commit the Docker image was built from (build argument `PALIM_COMMIT`), empty when not given. */
export const BUILD_COMMIT = process.env.PALIM_COMMIT?.trim() ?? "";

/**
 * Resolves a directory path from the environment. A leading `~` or `~/` is
 * expanded to the home directory (dotenv files do not expand it), and relative
 * paths are resolved against `base`.
 *
 * @param raw - Path as written in the environment
 * @param base - Directory that relative paths are resolved against
 * @param varName - Environment variable name, used in the error message
 * @param home - Home directory used for `~` expansion
 * @returns The absolute, normalized path
 * @throws {AssertionError} When `raw` starts with `~` but no home directory is known
 */
export function resolveConfigPath(raw: string, base: string, varName: string, home = process.env.HOME): string {
  let expanded = raw;
  if (raw === "~" || raw.startsWith("~/")) {
    assert(home, `${varName} uses ~ but $HOME is not set`);
    expanded = path.join(home, raw.slice(1));
  }
  return path.resolve(base, expanded);
}

export const WORK_DIR = (() => {
  assert(process.env.AGENT_WORK_DIR, "AGENT_WORK_DIR environment variable is required");
  return resolveConfigPath(process.env.AGENT_WORK_DIR, PROJECT_DIR, "AGENT_WORK_DIR");
})();
export const API_BASE_URL = process.env.OPENAI_API_BASE_URL || "";

// Default scheme http (use https for reverse-proxy / TLS termination)
const rawScheme = process.env.WEB_SCHEME || "http";
assert(rawScheme === "http" || rawScheme === "https", `Invalid WEB_SCHEME: "${rawScheme}" (must be "http" or "https")`);
const WEB_SCHEME: "http" | "https" = rawScheme;
// Default host localhost, or use WEB_HOST env variable
export const WEB_HOST = process.env.WEB_HOST ? process.env.WEB_HOST : "localhost";
// Default port 3000, or use WEB_PORT env variable
export const WEB_PORT = process.env.WEB_PORT ? Number.parseInt(process.env.WEB_PORT, 10) : 3000;

/**
 * Returns the server origin (scheme + host + port) with no trailing slash.
 * Wildcard bind addresses (::, 0.0.0.0) are replaced with localhost since
 * they are not valid for outbound requests.
 */
export function serverOrigin(): string {
  const host = WEB_HOST === "::" || WEB_HOST === "0.0.0.0" ? "localhost" : WEB_HOST;
  return `${WEB_SCHEME}://${host}:${WEB_PORT}`;
}

/**
 * Public base URL of the operator UI, for links that leave the server (e.g. in
 * notifications sent by workflows) and the OAuth2 redirect address of connections. Set it when Palim is reached through a
 * reverse proxy or another host name than `WEB_HOST`. Empty when not
 * configured. A trailing slash is removed.
 */
const WEB_PUBLIC_URL: string = (() => {
  const raw = process.env.WEB_PUBLIC_URL?.trim() ?? "";
  if (!raw) return "";
  assert(/^https?:\/\/[^\s]+$/.test(raw), `Invalid WEB_PUBLIC_URL: "${raw}" (must be an http(s) URL)`);
  return raw.replace(/\/+$/, "");
})();

/**
 * Returns the base URL users open the operator UI at, with no trailing slash:
 * `WEB_PUBLIC_URL` when set, otherwise {@link serverOrigin}.
 *
 * @returns The public base URL of the operator UI
 */
export function publicBaseUrl(): string {
  return WEB_PUBLIC_URL || serverOrigin();
}

/**
 * Returns `WEB_PUBLIC_URL` as configured (without a trailing slash), for
 * addresses that only make sense when the operator named a public address,
 * such as the OAuth client metadata document of connections.
 *
 * @returns The configured public URL, or an empty string when unset
 */
export function configuredPublicUrl(): string {
  return WEB_PUBLIC_URL;
}

/**
 * Reverse proxies whose `X-Forwarded-For` header is trusted when determining
 * the client IP (rate limiting, login throttling). Comma-separated IPs or CIDRs
 * from `TRUSTED_PROXIES`. Empty (default) means forwarding headers are ignored
 * and the TCP peer address is always used.
 */
export const TRUSTED_PROXIES: string[] = (() => {
  const raw = process.env.TRUSTED_PROXIES?.trim();
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [addr = "", bits, ...rest] = entry.split("/");
      const family = isIP(addr);
      const maxBits = family === 6 ? 128 : 32;
      const validBits = bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= maxBits);
      assert(
        family !== 0 && validBits && rest.length === 0,
        `Invalid TRUSTED_PROXIES entry: "${entry}" (expected an IP address or CIDR)`,
      );
      return entry;
    });
})();

/**
 * Whether Palim runs in development mode: only when `NODE_ENV` is exactly
 * `development`. An unset `NODE_ENV` (Bun does not set it, and `bun run start`
 * does not either) counts as production, so development-only relaxations
 * (public `authType: "none"` webhooks, no request rate limits) stay off unless
 * asked for. The only place that decides it.
 */
export const IS_DEV = process.env.NODE_ENV === "development";

/**
 * Largest HTTP request body the server accepts (Bun answers 413 above it;
 * its own default is 128 MB). Sized for the largest legitimate body, a portal
 * upload of up to `MAX_FILE_SIZE_MB` (`shared/forms`).
 */
export const MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024;

/** Built-in extensions shipped with the project. External extensions live in {@link EXTERNAL_EXTENSIONS_DIR}. */
export const BUILTIN_EXTENSIONS_DIR = path.resolve(PROJECT_DIR, "src/extensions");

/**
 * Resolves a path with symlinks expanded, also for paths that do not exist
 * yet: the deepest existing ancestor is resolved with `realpath` and the
 * missing remainder appended.
 *
 * @param target - Absolute path
 * @returns The canonical absolute path
 */
function canonicalPath(target: string): string {
  let existing = path.resolve(target);
  const rest: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    return path.join(realpathSync(existing), ...rest);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Checks whether `child` is `parent` itself or lies below it, after
 * resolving symlinks on both sides.
 *
 * @param child - Absolute path to test
 * @param parent - Absolute directory path
 * @returns True when `child` is inside (or equal to) `parent`
 */
export function isPathInside(child: string, parent: string): boolean {
  const rel = path.relative(canonicalPath(parent), canonicalPath(child));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Asserts that no server-owned directory is reachable from the agent sandbox,
 * which mounts all of `workDir` read-write. Both directions are checked:
 *
 * - the data directory (databases, compiled UI bundles served from the app
 *   origin, hot-loaded extensions that run in the server process) must not be
 *   inside the work directory, and the work directory must not be inside it;
 * - the project directory (source code, `.env`, `.env.keys`) must not be
 *   inside the work directory. The work directory may lie inside the project,
 *   as the default `<project>/.work/` does.
 *
 * @param dirs - Resolved directories: `workDir` (AGENT_WORK_DIR), `dataDir`
 *   (DATA_DIR, explicit or default) and `projectDir`
 * @throws When the agent sandbox would reach the data or project directory
 */
export function assertDirectoryLayout(dirs: { workDir: string; dataDir: string; projectDir: string }): void {
  const { workDir, dataDir, projectDir } = dirs;
  const sandbox = "the agent sandbox mounts AGENT_WORK_DIR read-write";
  if (isPathInside(projectDir, workDir)) {
    throw new Error(
      `AGENT_WORK_DIR (${workDir}) must not contain the project directory (${projectDir}): ${sandbox}, which would expose the source code, .env and .env.keys. Point AGENT_WORK_DIR to a directory outside the project or below it.`,
    );
  }
  if (isPathInside(dataDir, workDir)) {
    throw new Error(
      `DATA_DIR (${dataDir}) must not be inside AGENT_WORK_DIR (${workDir}): ${sandbox}. Move it outside and update DATA_DIR.`,
    );
  }
  if (isPathInside(workDir, dataDir)) {
    throw new Error(
      `AGENT_WORK_DIR (${workDir}) must not be inside DATA_DIR (${dataDir}): ${sandbox}, which would let the agent write databases and extensions. Move it outside and update AGENT_WORK_DIR.`,
    );
  }
}

/**
 * Resolves the data directory for database files (bunqueue.db, palim.db),
 * compiled extension UI bundles, and external extensions.
 *
 * If `DATA_DIR` is explicitly set in the environment, resolves it as a directory.
 * Otherwise defaults to `<PROJECT_DIR>/.palim/`. Explicit or default, the
 * layout must keep it and the project out of the agent sandbox
 * (see {@link assertDirectoryLayout}).
 *
 * @throws When the directory layout is unsafe, or when `DATA_DIR` is unset
 *   while a data directory from the former default `<AGENT_WORK_DIR>/.palim/` exists
 */
export const DATA_DIR: string = (() => {
  let dir: string;
  if (process.env.DATA_DIR) {
    dir = resolveConfigPath(process.env.DATA_DIR, PROJECT_DIR, "DATA_DIR");
  } else {
    const legacy = join(WORK_DIR, ".palim");
    if (existsSync(legacy)) {
      throw new Error(
        `Found a data directory inside AGENT_WORK_DIR (${legacy}), which the agent sandbox can write. Move it outside AGENT_WORK_DIR and set DATA_DIR to the new location.`,
      );
    }
    dir = join(PROJECT_DIR, ".palim");
  }
  assertDirectoryLayout({ workDir: WORK_DIR, dataDir: dir, projectDir: PROJECT_DIR });
  return dir;
})();

/** Directory for dynamically generated/external extensions (e.g. MCP skills). */
export const EXTERNAL_EXTENSIONS_DIR = join(DATA_DIR, "extensions");

/** Files uploaded in the portal whose answer was not sent yet, out of the agent's reach. */
export const PORTAL_UPLOADS_DIR = join(DATA_DIR, "portal-uploads");

/** Output directory for compiled extension UI bundles, served publicly at `/ext-ui/*`. */
export const EXT_UI_DIR = join(DATA_DIR, "ext-ui");

/** Frontend source directory; extension UI bundles compile the public UI kit from here. */
export const FRONTEND_SRC_DIR = path.resolve(PROJECT_DIR, "frontend/src");

// ---------------------------------------------------------------------------
// Authentication / user management
// ---------------------------------------------------------------------------

/** Username for the admin account seeded on first boot (empty users table). */
export const AUTH_ADMIN_USER = process.env.AUTH_ADMIN_USER || "admin";

/**
 * Password for the seeded admin account. When empty, a strong one-time password
 * is generated and logged once at boot so the operator can log in and change it.
 */
export const AUTH_ADMIN_PASSWORD = process.env.AUTH_ADMIN_PASSWORD || "";

/**
 * Session token lifetime in milliseconds. Defaults to 7 days. Controls how long
 * an issued login token remains valid before requiring re-authentication.
 */
export const AUTH_SESSION_TTL_MS: number = (() => {
  const raw = process.env.AUTH_SESSION_TTL_MS?.trim();
  if (!raw) return 7 * 24 * 60 * 60 * 1000;
  // Strict digits-only check: parseInt would silently accept "7d" as 7 ms.
  assert(/^\d+$/.test(raw), `Invalid AUTH_SESSION_TTL_MS: "${raw}" (must be a positive integer in milliseconds)`);
  const ttl = Number(raw);
  assert(
    ttl > 0 && Number.isSafeInteger(ttl),
    `Invalid AUTH_SESSION_TTL_MS: "${raw}" (must be a positive integer in milliseconds)`,
  );
  return ttl;
})();

// ---------------------------------------------------------------------------
// Portal (end-user frontend)
// ---------------------------------------------------------------------------

/**
 * Public base URL of the portal (e.g. "https://tasks.example.com"), used for
 * deep links in notifications and for the hint shown to portal accounts that
 * sign in to the operator UI. Empty when not configured. A trailing slash is
 * removed.
 */
export const PORTAL_PUBLIC_URL: string = (() => {
  const raw = process.env.PORTAL_PUBLIC_URL?.trim() ?? "";
  if (!raw) return "";
  assert(/^https?:\/\/[^\s]+$/.test(raw), `Invalid PORTAL_PUBLIC_URL: "${raw}" (must be an http(s) URL)`);
  return raw.replace(/\/+$/, "");
})();

/**
 * Whether human tasks (HITL) are enabled: the `humanTask` workflow step, the
 * portal API and the bundled portal app. Experimental, so off by default; set
 * `HITL_ENABLED=true` to turn it on. Stored tasks and portal accounts are kept
 * while it is off, but nothing can create or answer tasks.
 */
export const HITL_ENABLED: boolean = (() => {
  const raw = process.env.HITL_ENABLED?.trim().toLowerCase() ?? "";
  assert(
    ["", "true", "false", "1", "0"].includes(raw),
    `Invalid HITL_ENABLED: "${process.env.HITL_ENABLED}" (must be "true" or "false")`,
  );
  return raw === "true" || raw === "1";
})();

/**
 * Default time zone of the workflow template date functions (`formatDate`,
 * `addDays`, ...). Empty uses the server's time zone. Fails fast on a name the
 * runtime does not know.
 */
export const WORKFLOW_TIMEZONE: string = (() => {
  const raw = process.env.WORKFLOW_TIMEZONE?.trim() ?? "";
  if (raw === "") return "";
  let valid = true;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: raw });
  } catch {
    valid = false;
  }
  assert(valid, `Invalid WORKFLOW_TIMEZONE: "${raw}" (must be an IANA time zone such as "Europe/Berlin")`);
  return raw;
})();
