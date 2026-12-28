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
import { type CommandContext, type ExecResult, latin1FromBytes } from "just-bash";
import TurndownService from "turndown";
import type { AgentConnection, ConnectionRequest, ConnectionResponse } from "../../../connectionRequest";
import { type CurlRequest, CurlUsageError, parseCurlArgs, parseHeader } from "../../../curlArgs";
import { MAX_BYTES, MAX_REDIRECTS, TIMEOUT_MS, USER_AGENT } from "../../../limits";

/** Default maximum characters to return from a fetched page. */
const DEFAULT_MAX_LENGTH = 12_000;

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
 * Reads what `@<source>` names in a `curl` body option.
 *
 * @param source - A file path, or `-` for stdin
 * @param ctx - The command context
 * @returns The content
 * @throws {CurlUsageError} When the file cannot be read or the content is not UTF-8 text
 */
async function readCurlData(source: string, ctx: CommandContext): Promise<string> {
  let bytes: Uint8Array;
  if (source === "-") {
    bytes = Buffer.from(latin1FromBytes(ctx.stdin), "latin1");
  } else {
    try {
      bytes = await ctx.fs.readFileBuffer(ctx.fs.resolvePath(ctx.cwd, source));
    } catch (err) {
      throw new CurlUsageError(`failed to read ${source}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // The body travels as text; other bytes would arrive changed.
    throw new CurlUsageError(`${source === "-" ? "stdin" : source} is not UTF-8 text; only text can be sent`);
  }
}

/** Sends a parsed `curl` request, through the host when it names a connection. */
async function sendCurlRequest(request: CurlRequest, options: WebCommandOptions): Promise<RequestOutcome> {
  const { url, connection, method, headers, body } = request;
  if (connection) {
    return doConnectionRequest(
      { connection, path: url, method, headers, ...(body === undefined ? {} : { body }) },
      options,
    );
  }
  return doRequest(url, { method, headers, body, allowHosts: await allowHostsOf(options) });
}

/**
 * Builds a `curl`-like command handler that uses the same fetch infrastructure
 * as `web fetch`. The options it knows are those of `parseCurlArgs`; any other
 * one fails the command before a request is sent.
 *
 * @param options - Command configuration
 * @returns A handler function suitable for `registerProgram()`
 */
export function buildCurlCommand(options: WebCommandOptions = {}) {
  const defaultMaxLength = options.defaultMaxLength ?? DEFAULT_MAX_LENGTH;
  const failed = (message: string): ExecResult => ({ exitCode: 1, stdout: "", stderr: `curl: ${message}` });
  const succeeded = (stdout: string): ExecResult => ({ exitCode: 0, stdout, stderr: "" });

  return async (args: string[], ctx: CommandContext): Promise<ExecResult> => {
    let request: CurlRequest | "help";
    try {
      request = await parseCurlArgs(args, (source) => readCurlData(source, ctx));
    } catch (err) {
      if (err instanceof CurlUsageError) return failed(err.message);
      throw err;
    }
    if (request === "help") return succeeded(CURL_HELP);

    const result = await sendCurlRequest(request, options);
    if (!result.ok) return failed(result.error);
    const text = truncate(result.text, request.maxLength ?? defaultMaxLength);

    const { outputFile } = request;
    if (!outputFile) return succeeded(text);
    try {
      await ctx.fs.writeFile(ctx.fs.resolvePath(ctx.cwd, outputFile), text);
    } catch (err) {
      return failed(`failed to write to ${outputFile}: ${err instanceof Error ? err.message : String(err)}`);
    }
    return succeeded(request.silent ? "" : `Saved to ${outputFile} (${text.length} characters)`);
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
  -d, --data <data>              Send data in request body (implies POST if -X not set, repeatable);
                                 @<file> sends a text file without its line breaks, @- sends stdin.
                                 Sent as a form unless -H sets another Content-Type
      --data-binary <data>       Same as -d, but keeps the line breaks of a file
      --data-raw <data>          Same as -d, but @ has no special meaning
      --json <data>              Same as --data-binary, with JSON Content-Type and Accept headers
  -H, --header <"Name: Value">  Add a custom HTTP header (repeatable)
  -s, --silent                   Suppress progress/info messages
  -L, --location                 Follow redirects (default: on)
  -o, --output <file>            Write output to file instead of stdout
      --max-length <n>           Max characters to return (default: ${DEFAULT_MAX_LENGTH})
  -h, --help                     Show this help text

Accepted without effect: -S, -f (an HTTP error always fails), --compressed, -A on requests without
--connection (a browser User-Agent is always sent), -m and --connect-timeout (the timeout is always
${TIMEOUT_MS / 1000} seconds). Any other option is an error, and nothing is sent.

Examples:
  curl https://example.com
  curl --json '{"key":"value"}' https://api.example.com/data
  curl --json @payload.json https://api.example.com/data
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
