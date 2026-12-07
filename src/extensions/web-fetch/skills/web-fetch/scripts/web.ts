/**
 * Registers the `web` shell command for fetching and reading webpages
 * from the agent sandbox.
 *
 * Subcommands: fetch
 *
 * Also registers `curl` (with `--connection <name>` for requests signed in by
 * a connection on the host) and `connections list`.
 */

import { allowHostsFromSetting, createCommand, registerProgram, type SkillScriptContext, safeFetch } from "@ext/sdk";
import type { CommandContext, ExecResult } from "just-bash";
import TurndownService from "turndown";
import type { AgentConnection, ConnectionRequest, ConnectionResponse } from "../../../connectionRequest";
import { MAX_BYTES, MAX_REDIRECTS, TIMEOUT_MS, USER_AGENT } from "../../../limits";

/** Default maximum characters to return from a fetched page. */
const DEFAULT_MAX_LENGTH = 12_000;

/**
 * Parses a header string in "Key: Value" format.
 *
 * @param raw - Raw header string (e.g. "Authorization: Bearer abc123")
 * @returns Tuple of [name, value] or null if the format is invalid
 */
export function parseHeader(raw: string): [string, string] | null {
  const colonIdx = raw.indexOf(":");
  if (colonIdx < 1) return null;
  const name = raw.slice(0, colonIdx).trim();
  const value = raw.slice(colonIdx + 1).trim();
  if (!name) return null;
  return [name, value];
}

/**
 * Parses a semicolon-separated header string into a record of header entries.
 * Each header must be in "Key: Value" format. Entries with invalid format are
 * skipped and reported as errors.
 *
 * @param input - Semicolon-separated headers (e.g. "Authorization: Bearer x;X-Custom: val")
 * @returns Object with parsed `headers` record and any `errors` for malformed entries
 */
export function parseHeaders(input: string): { headers: Record<string, string>; errors: string[] } {
  const headers: Record<string, string> = {};
  const errors: string[] = [];

  const parts = input
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of parts) {
    const parsed = parseHeader(part);
    if (parsed) {
      headers[parsed[0]] = parsed[1];
    } else {
      errors.push(part);
    }
  }

  return { headers, errors };
}

/** Options for building the web command handler. */
export interface WebCommandOptions {
  /** Maximum characters to return (overrides default). */
  defaultMaxLength?: number;
  /**
   * Returns the internal hosts an administrator allows (the extension's
   * `allowHosts` setting). Read per request, so a settings change applies at
   * once. Without it, every private or loopback target is refused.
   */
  allowHosts?: () => Promise<readonly string[]> | readonly string[];
  /**
   * Sends a request with a connection's access data on the host
   * (`curl --connection`). Without it, `--connection` is refused.
   */
  connectionRequest?: (request: ConnectionRequest) => Promise<ConnectionOutcome>;
  /** Lists the connections the agent may use (`connections list`). */
  listConnections?: () => Promise<AgentConnection[]>;
}

/** Outcome of a host-side connection request: the response, or why it was refused. */
export type ConnectionOutcome = { ok: true; response: ConnectionResponse } | { ok: false; error: string };

/** Characters of an error body shown after the status line of a failed connection request. */
const ERROR_BODY_EXCERPT_CHARS = 2000;

/**
 * Reads the allowlist from the options.
 *
 * @param options - Command options
 * @returns The allowlist entries; `[]` when none or the provider fails
 */
async function allowHostsOf(options: WebCommandOptions): Promise<readonly string[]> {
  try {
    return (await options.allowHosts?.()) ?? [];
  } catch {
    return [];
  }
}

/** Outcome of {@link doRequest}: the page as text, or an error message. */
type RequestOutcome = { ok: true; text: string } | { ok: false; error: string };

/** Turns HTML into markdown; one instance serves every request. */
const turndownService = new TurndownService().remove(["head", "script", "style"]);

/**
 * Fetches a URL for the `web fetch` and `curl` commands through `safeFetch`
 * (private targets refused unless allowlisted, redirects re-checked, body
 * capped) and returns the page as text, HTML converted to markdown.
 *
 * @param url - The URL to fetch
 * @param request - Method, custom headers, body and allowlist
 * @returns The text, or an error message for a refused target, network error or non-2xx status
 */
async function doRequest(
  url: string,
  request: { method: string; headers: Record<string, string>; body?: string; allowHosts: readonly string[] },
): Promise<RequestOutcome> {
  // The browser User-Agent always wins, whatever case the caller used.
  const custom = Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== "user-agent");
  let res: Awaited<ReturnType<typeof safeFetch>>;
  try {
    res = await safeFetch(url, {
      method: request.method,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
        ...Object.fromEntries(custom),
      },
      body: request.body,
      allowHosts: request.allowHosts,
      maxBytes: MAX_BYTES,
      timeoutMs: TIMEOUT_MS,
      maxRedirects: MAX_REDIRECTS,
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!res.ok) return { ok: false, error: `HTTP ${res.status} ${res.statusText}`.trim() };
  return { ok: true, text: responseText(res.text(), res.headers.get("content-type") ?? "", res.truncated) };
}

/**
 * Turns a response body into text for the agent: HTML converted to markdown,
 * with a note when the download was cut.
 *
 * @param body - The response body
 * @param contentType - The `Content-Type` header
 * @param truncated - Whether the body was cut at {@link MAX_BYTES}
 * @returns The text
 */
function responseText(body: string, contentType: string, truncated: boolean): string {
  const start = body.trimStart();
  const isHtml = contentType.includes("html") || start.startsWith("<!") || start.startsWith("<html");
  let text = isHtml ? turndownService.turndown(body) : body;
  if (truncated) text += `\n\n[Download stopped at ${MAX_BYTES} bytes]`;
  return text;
}

/**
 * Sends a `curl --connection` request through the host and turns the answer
 * into a {@link RequestOutcome}. A non-2xx answer becomes an error with the
 * start of its body, since APIs explain refusals there.
 *
 * @param request - The request
 * @param options - Command options (connection request provider)
 * @returns The text, or an error message
 */
async function doConnectionRequest(request: ConnectionRequest, options: WebCommandOptions): Promise<RequestOutcome> {
  if (!options.connectionRequest) return { ok: false, error: "connections are not available here" };
  const outcome = await options.connectionRequest(request);
  if (!outcome.ok) return outcome;
  const { status, statusText, contentType, body, truncated } = outcome.response;
  if (status < 200 || status >= 300) {
    const excerpt = body.length > ERROR_BODY_EXCERPT_CHARS ? `${body.slice(0, ERROR_BODY_EXCERPT_CHARS)}…` : body;
    return { ok: false, error: `HTTP ${status} ${statusText}`.trim() + (excerpt ? `: ${excerpt}` : "") };
  }
  return { ok: true, text: responseText(body, contentType, truncated) };
}

/**
 * Cuts text to a character limit, noting the cut.
 *
 * @param text - The text
 * @param maxLength - The limit
 * @returns The text, truncated with a note when longer than `maxLength`
 */
function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}\n\n[Truncated - ${text.length} total characters, showing first ${maxLength}]`;
}

/**
 * Builds the `web` command handler function.
 *
 * Exported for unit testing - allows injecting options without
 * booting the full extension system.
 *
 * @param options - Command configuration
 * @returns A command handler suitable for `registerProgram()`
 */
export function buildWebCommand(options: WebCommandOptions = {}) {
  const maxLen = options.defaultMaxLength ?? DEFAULT_MAX_LENGTH;

  return createCommand({
    name: "web",
    description: "Fetch and read webpages from the internet.",
    subcommands: [
      {
        name: "fetch",
        description: "Fetch a webpage and return its text content",
        args: [{ name: "url", description: "URL to fetch (http:// or https://)" }],
        options: [
          {
            name: "max-length",
            short: "m",
            defaultValue: String(maxLen),
            description: "Max characters to return",
          },
          {
            name: "header",
            short: "H",
            multiple: true,
            description: 'HTTP header in "Name: Value" format',
          },
        ],
        handler: buildFetchHandler(maxLen, options),
      },
    ],
  });
}

/**
 * Builds a `curl`-like command handler that uses the same fetch infrastructure
 * as `web fetch`. Supports common curl flags: `-H` (headers), `-s` (silent),
 * `-L` (follow redirects, on by default), `-o` (output file), and
 * `--max-length` to control truncation.
 *
 * @param options - Command configuration
 * @returns A handler function suitable for `registerProgram()`
 */
export function buildCurlCommand(options: WebCommandOptions = {}) {
  const maxLen = options.defaultMaxLength ?? DEFAULT_MAX_LENGTH;

  return async (args: string[], ctx: CommandContext): Promise<ExecResult> => {
    // Manual arg parsing to match curl's flag style
    const headerArgs: string[] = [];
    const dataArgs: string[] = [];
    let silent = false;
    let outputFile = "";
    let maxLength = maxLen;
    let method = "";
    let url = "";
    let connection = "";

    let i = 0;
    while (i < args.length) {
      const token = args[i]!;

      if (token === "-X" || token === "--request") {
        const val = args[i + 1];
        if (!val) {
          return { exitCode: 1, stdout: "", stderr: "curl: option -X requires a value" };
        }
        method = val.toUpperCase();
        i += 2;
        continue;
      }

      if (token === "-d" || token === "--data" || token === "--data-raw") {
        const val = args[i + 1];
        if (!val) {
          return { exitCode: 1, stdout: "", stderr: "curl: option -d requires a value" };
        }
        dataArgs.push(val);
        i += 2;
        continue;
      }

      if (token === "--connection") {
        const val = args[i + 1];
        if (!val) {
          return { exitCode: 1, stdout: "", stderr: "curl: option --connection requires a connection name" };
        }
        connection = val;
        i += 2;
        continue;
      }

      if (token === "-H" || token === "--header") {
        const val = args[i + 1];
        if (!val) {
          return { exitCode: 1, stdout: "", stderr: "curl: option -H requires a value" };
        }
        headerArgs.push(val);
        i += 2;
        continue;
      }

      if (token === "-s" || token === "--silent") {
        silent = true;
        i++;
        continue;
      }

      if (token === "-L" || token === "--location") {
        // Follow redirects - already default behavior, accept silently
        i++;
        continue;
      }

      if (token === "-o" || token === "--output") {
        const val = args[i + 1];
        if (!val) {
          return { exitCode: 1, stdout: "", stderr: "curl: option -o requires a filename" };
        }
        outputFile = val;
        i += 2;
        continue;
      }

      if (token === "--max-length") {
        const val = args[i + 1];
        if (!val) {
          return { exitCode: 1, stdout: "", stderr: "curl: option --max-length requires a value" };
        }
        const parsed = Number.parseInt(val, 10);
        if (Number.isNaN(parsed) || parsed < 1) {
          return { exitCode: 1, stdout: "", stderr: "curl: --max-length must be a positive integer" };
        }
        maxLength = parsed;
        i += 2;
        continue;
      }

      if (token === "--help" || token === "-h") {
        return { exitCode: 0, stdout: CURL_HELP, stderr: "" };
      }

      // Skip unsupported flags that take no value
      if (token.startsWith("-") && token.length === 2 && !url) {
        // Unknown single-char flag without value - skip
        i++;
        continue;
      }

      // Skip unsupported long flags
      if (token.startsWith("--") && !url) {
        // Check if next arg looks like a value for this flag
        const next = args[i + 1];
        if (next && !next.startsWith("-")) {
          i += 2;
        } else {
          i++;
        }
        continue;
      }

      // Positional arg = URL
      if (!url) {
        url = token;
      }
      i++;
    }

    if (!url) {
      return { exitCode: 1, stdout: "", stderr: "curl: no URL specified\n\nUsage: curl [options] <url>" };
    }

    // Validate URL; with a connection it is a path below the connection's base URL
    if (!connection && !url.startsWith("http://") && !url.startsWith("https://")) {
      return { exitCode: 1, stdout: "", stderr: "curl: URL must start with http:// or https://" };
    }

    // If -d is provided without explicit -X, default to POST (like real curl)
    if (!method && dataArgs.length > 0) {
      method = "POST";
    }

    // Validate method
    const allowedMethods = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
    if (method && !allowedMethods.includes(method)) {
      return { exitCode: 1, stdout: "", stderr: `curl: unsupported method: ${method}` };
    }

    // Parse custom headers
    const customHeaders: Record<string, string> = {};
    for (const raw of headerArgs) {
      const parsed = parseHeader(raw);
      if (!parsed) {
        return { exitCode: 1, stdout: "", stderr: `curl: bad header format (expected "Name: Value"): ${raw}` };
      }
      customHeaders[parsed[0]] = parsed[1];
    }

    // Build request body from -d args (multiple -d are concatenated with &, like real curl)
    const requestBody = dataArgs.length > 0 ? dataArgs.join("&") : undefined;

    const result = connection
      ? await doConnectionRequest(
          {
            connection,
            path: url,
            method: (method || "GET") as ConnectionRequest["method"],
            headers: customHeaders,
            ...(requestBody === undefined ? {} : { body: requestBody }),
          },
          options,
        )
      : await doRequest(url, {
          method: method || "GET",
          headers: customHeaders,
          body: requestBody,
          allowHosts: await allowHostsOf(options),
        });
    if (!result.ok) return { exitCode: 1, stdout: "", stderr: `curl: ${result.error}` };
    const text = truncate(result.text, maxLength);

    // Output to file if -o was specified
    if (outputFile) {
      try {
        const resolvedPath = ctx.fs.resolvePath(ctx.cwd, outputFile);
        await ctx.fs.writeFile(resolvedPath, text);
        if (!silent) {
          return { exitCode: 0, stdout: `Saved to ${outputFile} (${text.length} characters)`, stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { exitCode: 1, stdout: "", stderr: `curl: failed to write to ${outputFile}: ${msg}` };
      }
    }

    return { exitCode: 0, stdout: text, stderr: "" };
  };
}

/** Help text for the curl command. */
const CURL_HELP = `Usage: curl [options] <url>
       curl --connection <name> [options] <path>

Fetch a webpage and return its text content (HTML is converted to markdown).

Options:
      --connection <name>        Sign in with a connection (see \`connections list\`); the URL is then a
                                 path below the connection's base URL. The access data stays on the host.
  -X, --request <method>         HTTP method (GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS)
  -d, --data <data>              Send data in request body (implies POST if -X not set, repeatable)
      --data-raw <data>          Same as -d
  -H, --header <"Name: Value">  Add a custom HTTP header (repeatable)
  -s, --silent                   Suppress progress/info messages
  -L, --location                 Follow redirects (default: on)
  -o, --output <file>            Write output to file instead of stdout
      --max-length <n>           Max characters to return (default: ${DEFAULT_MAX_LENGTH})
  -h, --help                     Show this help text

Examples:
  curl https://example.com
  curl -X POST -d '{"key":"value"}' -H "Content-Type: application/json" https://api.example.com/data
  curl -X PUT -d 'name=test' https://api.example.com/resource/1
  curl -H "Authorization: Bearer token" https://api.example.com/data
  curl -o page.md https://example.com
  curl --max-length 5000 https://example.com
  curl --connection gitea /api/v1/repos/acme/app/issues
  curl --connection gitea -X POST -H "Content-Type: application/json" -d '{"title":"Bug"}' /api/v1/repos/acme/app/issues`;

/**
 * Builds the `connections` command: lists the connections the agent may use
 * with `curl --connection`, without their access data.
 *
 * @param options - Command options (connection list provider)
 * @returns A command handler suitable for `registerProgram()`
 */
export function buildConnectionsCommand(options: WebCommandOptions = {}) {
  return createCommand({
    name: "connections",
    description: "Connections the agent may use with `curl --connection`.",
    subcommands: [
      {
        name: "list",
        description: "List the connections you may use (name, type, base URL, status, description)",
        handler: async (): Promise<ExecResult> => {
          let list: AgentConnection[];
          try {
            list = (await options.listConnections?.()) ?? [];
          } catch (err) {
            return { exitCode: 1, stdout: "", stderr: `Error: ${err instanceof Error ? err.message : String(err)}` };
          }
          if (list.length === 0) {
            return {
              exitCode: 0,
              stdout:
                "No connections are open to the agent. An administrator can allow one by adding the consumer `agent:sandbox` (or `agent:*`) on the Connections page.",
              stderr: "",
            };
          }
          const lines = list.map((c) => {
            const base = c.baseUrl ? ` ${c.baseUrl}` : "";
            const description = c.description ? ` - ${c.description}` : "";
            return `${c.name} (${c.type}, ${c.status})${base}${description}`;
          });
          return { exitCode: 0, stdout: lines.join("\n"), stderr: "" };
        },
      },
    ],
  });
}

/**
 * Reads the extension's `allowHosts` setting from its route. Any failure
 * yields `[]`, so private targets stay refused.
 *
 * @param ctx - The skill script context
 * @returns The allowlist entries
 */
async function fetchAllowHosts(ctx: SkillScriptContext): Promise<string[]> {
  try {
    const res = await ctx.fetch(`${ctx.baseUrl}/allow-hosts`);
    if (!res.ok) return [];
    const data = (await res.json()) as { allowHosts?: unknown };
    return allowHostsFromSetting(data.allowHosts);
  } catch {
    return [];
  }
}

/**
 * Posts a `curl --connection` request to the extension's route, which signs
 * it in on the host. The request carries the ambient identity of the job.
 *
 * @param ctx - The skill script context
 * @param request - The request
 * @returns The response, or the route's error message
 */
async function postConnectionRequest(ctx: SkillScriptContext, request: ConnectionRequest): Promise<ConnectionOutcome> {
  let res: Response;
  try {
    res = await ctx.fetch(`${ctx.baseUrl}/connection-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const data = (await res.json().catch(() => ({}))) as Partial<ConnectionResponse> & { error?: unknown };
  if (!res.ok) {
    return { ok: false, error: typeof data.error === "string" ? data.error : `HTTP ${res.status} from the host` };
  }
  return { ok: true, response: data as ConnectionResponse };
}

/**
 * Reads the connections the agent may use from the extension's route.
 *
 * @param ctx - The skill script context
 * @returns The connections
 * @throws If the route cannot be reached or refuses
 */
async function fetchConnections(ctx: SkillScriptContext): Promise<AgentConnection[]> {
  const res = await ctx.fetch(`${ctx.baseUrl}/connections`);
  if (!res.ok) throw new Error(`HTTP ${res.status} from the host`);
  const data = (await res.json()) as { connections?: AgentConnection[] };
  return data.connections ?? [];
}

/**
 * Registers the `web` shell command with the sandbox.
 *
 * @param skillName - The skill name this program belongs to
 * @param ctx - Pre-built URLs provided by the extension registry
 */
export async function registerSkill(skillName: string, ctx: SkillScriptContext) {
  const useAlternativeMessage = {
    exitCode: 1,
    stdout: "Use `web fetch` or `curl` instead!",
    stderr: "Use `web fetch` or `curl` instead!",
  };
  const options: WebCommandOptions = {
    allowHosts: () => fetchAllowHosts(ctx),
    connectionRequest: (request) => postConnectionRequest(ctx, request),
    listConnections: () => fetchConnections(ctx),
  };
  const command = buildWebCommand(options);
  const curlCommand = buildCurlCommand(options);

  registerProgram("web", command, skillName);
  registerProgram("curl", curlCommand, skillName);
  registerProgram("connections", buildConnectionsCommand(options), skillName);
  registerProgram("wget", async () => useAlternativeMessage, skillName);
}

// ---------------------------------------------------------------------------
// Handler factories
// ---------------------------------------------------------------------------

/**
 * Builds the fetch subcommand handler.
 *
 * @param defaultMaxLength - Default max characters for output
 * @param options - Command options (allowlist provider)
 * @returns Handler function for the fetch subcommand
 */
function buildFetchHandler(defaultMaxLength: number, options: WebCommandOptions) {
  return async (
    _ctx: CommandContext,
    args: { get(name: string): string; option(name: string): string; options(name: string): string[] },
  ): Promise<ExecResult> => {
    const url = args.get("url");
    const maxLengthStr = args.option("max-length");
    const headerArgs = args.options("header");

    // Validate URL
    if (!url.startsWith("http://") && !url.startsWith("https://")) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: "Error: URL must start with http:// or https://",
      };
    }

    // Parse max length from option (always present due to defaultValue)
    let maxLength = defaultMaxLength;
    if (maxLengthStr) {
      const parsed = Number.parseInt(maxLengthStr, 10);
      if (Number.isNaN(parsed) || parsed < 1) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: "Error: --max-length must be a positive integer",
        };
      }
      maxLength = parsed;
    }

    // Parse custom headers from --header / -H options
    const customHeaders: Record<string, string> = {};
    for (const raw of headerArgs) {
      const parsed = parseHeader(raw);
      if (!parsed) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Error: Invalid header format (expected "Name: Value"): ${raw}`,
        };
      }
      customHeaders[parsed[0]] = parsed[1];
    }

    const result = await doRequest(url, {
      method: "GET",
      headers: customHeaders,
      allowHosts: await allowHostsOf(options),
    });
    if (!result.ok) return { exitCode: 1, stdout: "", stderr: `Error: ${result.error}` };
    return { exitCode: 0, stdout: truncate(result.text, maxLength), stderr: "" };
  };
}
