/**
 * Reads the arguments of the sandbox's `curl` command.
 *
 * Only the options listed here exist. Any other one is an error, never
 * skipped: a skipped option would send a different request than the agent
 * asked for and still report success.
 *
 * @module
 */

/** HTTP methods the command sends. */
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** An HTTP method the command sends. */
export type CurlMethod = (typeof METHODS)[number];

/** Short options and the long option each stands for. */
const SHORT_OPTIONS: Readonly<Record<string, string>> = {
  A: "--user-agent",
  d: "--data",
  f: "--fail",
  H: "--header",
  h: "--help",
  L: "--location",
  m: "--max-time",
  o: "--output",
  S: "--show-error",
  s: "--silent",
  X: "--request",
};

/** Options without a value. */
const FLAGS: ReadonlySet<string> = new Set([
  "--compressed",
  "--fail",
  "--help",
  "--location",
  "--show-error",
  "--silent",
]);

/** Options with a value, and what the value is called in error messages. */
const VALUE_OPTIONS: Readonly<Record<string, string>> = {
  "--connect-timeout": "a value",
  "--connection": "a connection name",
  "--data": "a value",
  "--data-ascii": "a value",
  "--data-binary": "a value",
  "--data-raw": "a value",
  "--header": "a value",
  "--json": "a value",
  "--max-length": "a value",
  "--max-time": "a value",
  "--output": "a filename",
  "--request": "a value",
  "--user-agent": "a value",
};

/** Options whose value goes into the request body; an empty body is a valid one. */
const BODY_OPTIONS: ReadonlySet<string> = new Set(["--data", "--data-ascii", "--data-binary", "--data-raw", "--json"]);

/** A mistake in the arguments; the message is shown to the agent. */
export class CurlUsageError extends Error {}

/** One option as given, under its long name. */
interface GivenOption {
  name: string;
  value: string;
}

/** What a `curl` call asks for. */
export interface CurlRequest {
  /** The URL, or the path below the connection's base URL. */
  url: string;
  /** Name of the connection that signs the request, or `""`. */
  connection: string;
  method: CurlMethod;
  headers: Record<string, string>;
  /** The request body; absent when no body option was given. */
  body?: string;
  /** File to write the answer to, or `""` for stdout. */
  outputFile: string;
  silent: boolean;
  /** Maximum characters to return; absent when not given. */
  maxLength?: number;
}

/** Reads what `@<source>` in a body option names: a file, or stdin for `-`. */
export type ReadCurlData = (source: string) => Promise<string>;

/**
 * Reads the arguments of a `curl` call.
 *
 * @param args - The arguments after the command name
 * @param readData - Reads the file or stdin a body option names with `@`
 * @returns The request, or `"help"` when help was asked for
 * @throws {CurlUsageError} When an option is unknown or its value is missing or unusable, or
 *   when there is not exactly one URL
 * @throws Whatever `readData` throws
 */
export async function parseCurlArgs(args: readonly string[], readData: ReadCurlData): Promise<CurlRequest | "help"> {
  const { options, urls } = splitCurlArgs(args);
  if (options.some((o) => o.name === "--help")) return "help";

  const lastValue = (name: string): string => options.findLast((o) => o.name === name)?.value ?? "";

  const url = urls[0];
  if (!url) throw new CurlUsageError("no URL specified\n\nUsage: curl [options] <url>");
  if (urls.length > 1) throw new CurlUsageError(`only one URL per call, got ${urls.length}: ${urls.join(" ")}`);
  const connection = lastValue("--connection");
  // With a connection, the URL is a path below the connection's base URL.
  if (!connection && !/^https?:\/\//.test(url)) throw new CurlUsageError("URL must start with http:// or https://");

  const body = await readBody(options, readData);
  const maxLength = lastValue("--max-length");
  return {
    url,
    connection,
    method: readMethod(lastValue("--request"), body !== undefined),
    headers: readHeaders(options),
    ...(body === undefined ? {} : { body }),
    outputFile: lastValue("--output"),
    silent: options.some((o) => o.name === "--silent"),
    ...(maxLength ? { maxLength: readMaxLength(maxLength) } : {}),
  };
}

/** Splits the arguments into options (long names) and URLs. */
function splitCurlArgs(args: readonly string[]): { options: GivenOption[]; urls: string[] } {
  const options: GivenOption[] = [];
  const urls: string[] = [];
  const rest = [...args];

  /** Adds an option; `attached` is a value written into the same argument (`-XPOST`). */
  const addWithValue = (name: string, shown: string, attached?: string): void => {
    const value = attached ?? rest.shift();
    if (value === undefined || (value === "" && !BODY_OPTIONS.has(name))) {
      throw new CurlUsageError(`option ${shown} requires ${VALUE_OPTIONS[name]}`);
    }
    options.push({ name, value });
  };

  while (rest.length > 0) {
    const arg = rest.shift()!;
    if (arg === "--") {
      urls.push(...rest);
      break;
    }
    if (arg.startsWith("--")) {
      if (FLAGS.has(arg)) options.push({ name: arg, value: "" });
      else if (Object.hasOwn(VALUE_OPTIONS, arg)) addWithValue(arg, arg);
      else throw unsupportedOption(arg);
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      urls.push(arg);
      continue;
    }
    // Short options may be joined (`-sSL`); the first one with a value takes the rest (`-sXPOST`).
    for (let i = 1; i < arg.length; i++) {
      const shown = `-${arg[i]}`;
      const name = Object.hasOwn(SHORT_OPTIONS, arg[i]!) ? SHORT_OPTIONS[arg[i]!]! : undefined;
      if (!name) throw unsupportedOption(shown);
      if (FLAGS.has(name)) {
        options.push({ name, value: "" });
        continue;
      }
      addWithValue(name, shown, arg.slice(i + 1) || undefined);
      break;
    }
  }
  return { options, urls };
}

/** The error for an option this command does not have. */
function unsupportedOption(shown: string): CurlUsageError {
  return new CurlUsageError(`option ${shown} is not supported, nothing was sent; see curl --help`);
}

/**
 * Joins the body options as curl does: `--json` values directly, others with `&`.
 *
 * @returns The body, or undefined when no body option was given
 */
async function readBody(options: readonly GivenOption[], readData: ReadCurlData): Promise<string | undefined> {
  let body: string | undefined;
  for (const { name, value } of options) {
    if (!BODY_OPTIONS.has(name)) continue;
    const fromSource = value.startsWith("@") && name !== "--data-raw";
    let part = fromSource ? await readData(value.slice(1)) : value;
    // curl drops line breaks from a file given to -d; --data-binary and --json keep them.
    if (fromSource && (name === "--data" || name === "--data-ascii")) part = part.replace(/[\r\n]/g, "");
    if (body === undefined) body = part;
    else body += name === "--json" ? part : `&${part}`;
  }
  return body;
}

/** Reads the method; without one, a request with a body is a POST. */
function readMethod(given: string, hasBody: boolean): CurlMethod {
  if (!given) return hasBody ? "POST" : "GET";
  const method = METHODS.find((m) => m === given.toUpperCase());
  if (!method) throw new CurlUsageError(`unsupported method: ${given.toUpperCase()}`);
  return method;
}

/** Collects the headers; the body options add theirs unless they are given. */
function readHeaders(options: readonly GivenOption[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const { name, value } of options) {
    if (name === "--user-agent") headers["User-Agent"] = value;
    if (name !== "--header") continue;
    const parsed = parseHeader(value);
    if (!parsed) throw new CurlUsageError(`bad header format (expected "Name: Value"): ${value}`);
    headers[parsed[0]] = parsed[1];
  }
  const given = new Set(Object.keys(headers).map((h) => h.toLowerCase()));
  for (const [name, value] of Object.entries(bodyHeaders(options))) {
    if (!given.has(name.toLowerCase())) headers[name] = value;
  }
  return headers;
}

/** The headers curl sends for a body: JSON for `--json`, a form for the other body options. */
function bodyHeaders(options: readonly GivenOption[]): Record<string, string> {
  if (options.some((o) => o.name === "--json")) {
    return { "Content-Type": "application/json", Accept: "application/json" };
  }
  if (options.some((o) => BODY_OPTIONS.has(o.name))) return { "Content-Type": "application/x-www-form-urlencoded" };
  return {};
}

/** Reads `--max-length`. */
function readMaxLength(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed) || parsed < 1) throw new CurlUsageError("--max-length must be a positive integer");
  return parsed;
}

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
