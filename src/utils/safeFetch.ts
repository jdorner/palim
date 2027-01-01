/**
 * Outbound HTTP for requests whose target the agent or a workflow controls.
 *
 * `safeFetch` closes the SSRF paths that a plain `fetch(url)` leaves open:
 * - every hop (the first request and each redirect) resolves the host and
 *   rejects loopback, private, link-local (cloud metadata), CGNAT, multicast
 *   and reserved addresses, including IPv4 embedded in IPv6;
 * - the request goes to the checked IP, so a second DNS answer cannot swap in
 *   an internal address (DNS rebinding). TLS still verifies the real hostname
 *   (unless `allowSelfSigned` exempts the requested origin);
 * - redirects are followed by hand, at most `maxRedirects` times, and
 *   credentials are dropped when a redirect leaves the origin;
 * - the body is read as a stream and cut at `maxBytes`;
 * - one timeout covers the whole exchange, body included.
 *
 * Operators let intentional internal targets through with `allowHosts`.
 *
 * `guardedFetch` has the same address check and pinning for clients that
 * stream responses and handle redirects and time limits themselves (the MCP
 * SDK). `findPrivateTarget` tells when an address is saved whether it is internal.
 *
 * Kept free of `@src`/`@shared` imports: it is re-exported from `@ext/sdk`.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/** Default cap on the response body, in bytes. */
export const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;

/** Default timeout for the whole exchange, in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Default number of redirects followed. */
export const DEFAULT_MAX_REDIRECTS = 10;

/** One resolved address of a hostname. */
export interface ResolvedAddress {
  /** The IP address. */
  address: string;
  /** 4 or 6. */
  family: number;
}

/** Resolves a hostname to all its addresses (injectable for tests). */
export type HostResolver = (hostname: string) => Promise<ResolvedAddress[]>;

/** Options for {@link safeFetch}. */
export interface SafeFetchOptions {
  /** HTTP method. Default `GET`. */
  method?: string;
  /** Request headers. */
  headers?: Record<string, string>;
  /** Request body, sent for methods other than GET and HEAD. */
  body?: string;
  /**
   * Internal targets the operator allows on purpose: hostnames (`llm.lan`),
   * domain suffixes (`.corp.example`), IP addresses or CIDR ranges
   * (`192.168.1.0/24`, `fd00::/8`).
   */
  allowHosts?: readonly string[];
  /** Cap on the response body in bytes; the rest is dropped and `truncated` set. Default 10 MiB. */
  maxBytes?: number;
  /** Timeout for the whole exchange, body included. Default 30 s. */
  timeoutMs?: number;
  /** Redirects to follow; 0 returns the 3xx response as is. Default 10. */
  maxRedirects?: number;
  /**
   * More headers that carry credentials (e.g. an API key header such as
   * `X-API-Key`). Like `Authorization` and `Cookie`, they are dropped when a
   * redirect leaves the origin.
   */
  credentialHeaders?: readonly string[];
  /**
   * Accepts any TLS certificate (self-signed, expired, for another hostname)
   * from the origin of the requested URL. A redirect to another origin is
   * verified again. Default false.
   */
  allowSelfSigned?: boolean;
  /** Aborts the request (e.g. a cancelled workflow step). */
  signal?: AbortSignal;
  /** Hostname resolver. Default `dns.lookup` with `all: true`. */
  resolve?: HostResolver;
}

/** A response whose body has already been read (and capped). */
export interface SafeFetchResponse {
  /** HTTP status code. */
  status: number;
  /** HTTP status text. */
  statusText: string;
  /** `true` for a 2xx status. */
  ok: boolean;
  /** Response headers. */
  headers: Headers;
  /** The URL that produced this response, after redirects. */
  url: string;
  /** The body bytes, at most `maxBytes`. */
  body: Uint8Array;
  /** `true` when the body was longer than `maxBytes` and was cut. */
  truncated: boolean;
  /**
   * Decodes the body as UTF-8.
   *
   * @returns The body text
   */
  text(): string;
}

/** Thrown when a target is refused, before any byte is sent to it. */
export class BlockedTargetError extends Error {
  /**
   * @param message - Why the target is refused
   */
  constructor(message: string) {
    super(message);
    this.name = "BlockedTargetError";
  }
}

/** Thrown when the whole exchange takes longer than `timeoutMs`. */
export class RequestTimeoutError extends Error {
  /**
   * @param timeoutMs - The timeout that elapsed
   */
  constructor(readonly timeoutMs: number) {
    super(`Request timed out after ${timeoutMs} ms`);
    this.name = "RequestTimeoutError";
  }
}

/** Ranges no agent- or workflow-driven request may reach unless allowlisted. */
const BLOCKED_V4: ReadonlyArray<[string, number]> = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
];

const BLOCKED_V6: ReadonlyArray<[string, number]> = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["100::", 64], // discard
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
];

const blockList = new BlockList();
for (const [net, prefix] of BLOCKED_V4) blockList.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of BLOCKED_V6) blockList.addSubnet(net, prefix, "ipv6");

/**
 * Expands an IPv6 address into its eight 16-bit groups.
 *
 * @param address - An IPv6 address (may end in dotted IPv4)
 * @returns The eight groups, or `null` when the text is not IPv6
 */
function ipv6Groups(address: string): number[] | null {
  let text = address.split("%")[0] ?? "";
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted?.[1]) {
    const octets = dotted[1].split(".").map(Number);
    if (octets.some((o) => o > 255)) return null;
    const [a = 0, b = 0, c = 0, d = 0] = octets;
    text = `${text.slice(0, -dotted[1].length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const parts = [...head, ...Array<string>(Math.max(fill, 0)).fill("0"), ...tail];
  if (parts.length !== 8) return null;
  const groups = parts.map((p) => Number.parseInt(p, 16));
  return groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff) ? null : groups;
}

/**
 * Returns the IPv4 address an IPv6 address carries, for the forms that route
 * to it: IPv4-mapped (`::ffff:a.b.c.d`), IPv4-compatible (`::a.b.c.d`),
 * NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`).
 *
 * @param address - An IPv6 address
 * @returns The embedded IPv4 address, or `null`
 */
export function embeddedIPv4(address: string): string | null {
  const g = ipv6Groups(address);
  if (!g) return null;
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  const zeros = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 5) && g[5] === 0xffff) return v4(g[6]!, g[7]!);
  if (zeros(0, 6) && (g[6]! > 0 || g[7]! > 1)) return v4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b && zeros(2, 6)) return v4(g[6]!, g[7]!);
  if (g[0] === 0x2002) return v4(g[1]!, g[2]!);
  return null;
}

/**
 * Tells whether an IP address is in a range that agent- or workflow-driven
 * requests may not reach (loopback, private, link-local, CGNAT, multicast,
 * reserved, documentation), looking through IPv4 embedded in IPv6.
 *
 * @param address - An IPv4 or IPv6 address
 * @returns `true` when the address is blocked; non-IP input counts as blocked
 */
export function isBlockedAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return blockList.check(address, "ipv4");
  if (version !== 6) return true;
  const bare = address.split("%")[0] ?? address;
  if (blockList.check(bare, "ipv6")) return true;
  const v4 = embeddedIPv4(bare);
  return v4 !== null && blockList.check(v4, "ipv4");
}

/** A parsed allowlist: hostnames, domain suffixes and IP ranges. */
export interface HostAllowlist {
  /** Exact hostnames, lower case. */
  hosts: Set<string>;
  /** Domain suffixes with their leading dot, lower case. */
  suffixes: string[];
  /** IP addresses and CIDR ranges. */
  ranges: BlockList;
}

/**
 * Parses allowlist entries. Unparseable CIDRs are skipped.
 *
 * @param entries - Hostnames, `.suffix` entries, IPs and CIDRs
 * @returns The parsed allowlist
 */
export function parseAllowlist(entries: readonly string[] = []): HostAllowlist {
  const list: HostAllowlist = { hosts: new Set(), suffixes: [], ranges: new BlockList() };
  for (const raw of entries) {
    const entry = raw
      .trim()
      .toLowerCase()
      .replace(/^\[|\]$/g, "");
    if (!entry) continue;
    const [net = "", prefixText] = entry.split("/");
    const version = isIP(net);
    if (version) {
      const max = version === 4 ? 32 : 128;
      const prefix = prefixText === undefined ? max : Number(prefixText);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) continue;
      list.ranges.addSubnet(net, prefix, version === 4 ? "ipv4" : "ipv6");
    } else if (entry.startsWith(".")) {
      list.suffixes.push(entry);
    } else {
      list.hosts.add(entry);
    }
  }
  return list;
}

/**
 * Normalizes an allowlist setting: an array of strings, or one string with
 * entries separated by commas or whitespace (the env-var form).
 *
 * @param value - The raw setting value
 * @returns The entries; anything else yields `[]`
 */
export function allowHostsFromSetting(value: unknown): string[] {
  const items = typeof value === "string" ? value.split(/[\s,]+/) : Array.isArray(value) ? value : [];
  return items.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
}

/**
 * Tells whether a hostname is allowlisted by name.
 *
 * @param hostname - Lower-case hostname without brackets
 * @param list - The parsed allowlist
 * @returns `true` on an exact or suffix match
 */
function hostAllowed(hostname: string, list: HostAllowlist): boolean {
  if (list.hosts.has(hostname)) return true;
  return list.suffixes.some((s) => hostname.endsWith(s));
}

/**
 * Tells whether an address is in an allowlisted range.
 *
 * @param address - An IP address
 * @param list - The parsed allowlist
 * @returns `true` when a range contains it
 */
function addressAllowed(address: string, list: HostAllowlist): boolean {
  const version = isIP(address);
  if (!version) return false;
  return list.ranges.check(address.split("%")[0] ?? address, version === 4 ? "ipv4" : "ipv6");
}

/** Default resolver: every address `dns.lookup` returns. */
const defaultResolve: HostResolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });

/**
 * Resolves a URL's host to the addresses to connect to, refusing blocked
 * addresses that the allowlist does not cover. Every address of the name must
 * pass, so a mixed public/private answer is refused too.
 *
 * @param url - The target URL
 * @param list - The parsed allowlist
 * @param resolve - Hostname resolver
 * @returns The addresses to connect to, in the resolver's order (at least one)
 * @throws {BlockedTargetError} When the scheme is not http(s), the name does not resolve, or an address is blocked
 */
export async function resolveTargets(url: URL, list: HostAllowlist, resolve: HostResolver): Promise<ResolvedAddress[]> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedTargetError(`Only http and https URLs are allowed, not ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new BlockedTargetError("URLs with credentials (user:pass@host) are not allowed");
  }
  const hostname = bareHostname(url);
  const literal = isIP(hostname);
  let addresses: ResolvedAddress[];
  if (literal) {
    addresses = [{ address: hostname, family: literal }];
  } else {
    try {
      addresses = await resolve(hostname);
    } catch (err) {
      throw new BlockedTargetError(`Cannot resolve ${hostname}: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (addresses.length === 0) throw new BlockedTargetError(`Cannot resolve ${hostname}`);
  }
  const byName = !literal && hostAllowed(hostname, list);
  for (const a of addresses) {
    if (!byName && isBlockedAddress(a.address) && !addressAllowed(a.address, list)) {
      throw new BlockedTargetError(
        `Refusing to connect to ${hostname} (${a.address}): private, loopback or reserved address. ` +
          'An administrator can allow it: with "Allow internal network" on the connection or MCP server, ' +
          "else in the extension's allowHosts setting.",
      );
    }
  }
  return addresses;
}

/**
 * The hostname of a URL in lower case, without the brackets of an IPv6 address.
 *
 * @param url - The URL
 * @returns The bare hostname
 */
function bareHostname(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
}

/** An address in the internal network that a URL leads to. */
export interface PrivateTarget {
  /** The URL's hostname. */
  hostname: string;
  /** The private, loopback or reserved address it stands for. */
  address: string;
}

/** Time limit of the name lookup in {@link findPrivateTarget}. */
const LOOKUP_TIMEOUT_MS = 3_000;

/**
 * Tells whether a URL leads into the internal network right now. Meant for
 * hints when an address is saved; it protects nothing, because a name can
 * change its address later. Requests need {@link safeFetch} or {@link guardedFetch}.
 *
 * @param url - The URL
 * @param resolve - Hostname resolver
 * @returns The first internal address, null when all are public, or undefined when the URL is invalid or its name does not resolve (in time)
 */
export async function findPrivateTarget(
  url: string,
  resolve: HostResolver = defaultResolve,
): Promise<PrivateTarget | null | undefined> {
  if (!URL.canParse(url)) return undefined;
  const hostname = bareHostname(new URL(url));
  if (isIP(hostname)) return isBlockedAddress(hostname) ? { hostname, address: hostname } : null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ResolvedAddress[]>((done) => {
    timer = setTimeout(() => done([]), LOOKUP_TIMEOUT_MS);
  });
  try {
    const addresses = await Promise.race([resolve(hostname), timeout]);
    if (addresses.length === 0) return undefined;
    const blocked = addresses.find((a) => isBlockedAddress(a.address));
    return blocked ? { hostname, address: blocked.address } : null;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why an address is refused that leads into the internal network.
 *
 * @param target - The internal address
 * @returns The message, naming the setting that allows it
 */
export function privateTargetMessage(target: PrivateTarget): string {
  const where = target.hostname === target.address ? target.hostname : `${target.hostname} (${target.address})`;
  return `${where} is in the internal network; turn on "Allow internal network" to use it`;
}

/** Headers that must not follow a redirect to another origin. */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/**
 * Reads a response body up to a byte cap.
 *
 * @param res - The response
 * @param maxBytes - The cap
 * @returns The bytes read and whether the body was longer
 */
async function readCapped(res: Response, maxBytes: number): Promise<{ body: Uint8Array; truncated: boolean }> {
  if (!res.body) return { body: new Uint8Array(0), truncated: false };
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - size));
        size = maxBytes;
        truncated = true;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    if (truncated) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    body.set(c, offset);
    offset += c.byteLength;
  }
  return { body, truncated };
}

/**
 * Builds the URL that connects to `address` while asking for `url`.
 *
 * @param url - The requested URL
 * @param address - The checked address
 * @returns The URL with the host replaced by the address
 */
function pinnedUrl(url: URL, address: ResolvedAddress): string {
  const pinned = new URL(url.href);
  pinned.hostname = address.family === 6 ? `[${address.address}]` : address.address;
  return pinned.href;
}

/** Error codes of Bun's fetch for a connection that was never made, so nothing was sent (the last two: Bun 1.4). */
const NOT_CONNECTED_CODES = new Set([
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ConnectionRefused",
  "FailedToOpenSocket",
]);

/**
 * Sends one request to the first of the checked addresses that accepts a
 * connection (`localhost` is often `::1` and `127.0.0.1`, with a server on only
 * one of them). Redirects are not followed.
 *
 * @param url - The requested URL
 * @param addresses - The checked addresses
 * @param init - The request; its `headers` get the original `Host`
 * @param unverified - Whether any TLS certificate is accepted
 * @returns The response
 * @throws The error of the last address tried
 */
async function fetchPinned(
  url: URL,
  addresses: readonly ResolvedAddress[],
  init: RequestInit & { headers: Headers },
  unverified: boolean,
): Promise<Response> {
  init.headers.set("host", url.host);
  const hostname = bareHostname(url);
  const request = {
    ...init,
    redirect: "manual",
    ...(url.protocol === "https:"
      ? {
          tls: {
            ...(isIP(hostname) ? {} : { serverName: hostname }),
            ...(unverified ? { rejectUnauthorized: false } : {}),
          },
        }
      : {}),
  } as RequestInit;
  for (let i = 0; ; i++) {
    try {
      return await fetch(pinnedUrl(url, addresses[i]!), request);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (i + 1 >= addresses.length || typeof code !== "string" || !NOT_CONNECTED_CODES.has(code)) throw err;
    }
  }
}

/** Options for {@link guardedFetch}. */
export interface GuardedFetchOptions {
  /** Internal targets that are allowed, as in {@link SafeFetchOptions.allowHosts}. */
  allowHosts?: readonly string[];
  /** Origin whose TLS certificate is not verified. */
  unverifiedOrigin?: string;
  /** Hostname resolver. Default `dns.lookup` with `all: true`. */
  resolve?: HostResolver;
}

/**
 * Creates a `fetch` that checks and pins the target address of every request
 * like {@link safeFetch}, but streams the response. It never follows a
 * redirect: the caller gets the 3xx response and sends the next request through
 * the same function. Size and time limits are the caller's.
 *
 * @param options - Allowed internal targets and TLS exemption
 * @returns The fetch function; it throws {@link BlockedTargetError} for a refused target
 */
export function guardedFetch(
  options: GuardedFetchOptions = {},
): (input: string | URL, init?: RequestInit) => Promise<Response> {
  const list = parseAllowlist(options.allowHosts);
  const resolve = options.resolve ?? defaultResolve;
  return async (input, init) => {
    const url = new URL(input);
    const addresses = await resolveTargets(url, list, resolve);
    const response = await fetchPinned(
      url,
      addresses,
      { ...init, headers: new Headers(init?.headers) },
      url.origin === options.unverifiedOrigin,
    );
    // Callers resolve relative addresses against it, so it must not show the pinned IP.
    Object.defineProperty(response, "url", { value: url.href });
    return response;
  };
}

/**
 * Sends an HTTP request to a target the agent or a workflow controls, with the
 * SSRF, redirect, size and time limits described in the module comment.
 *
 * @param input - The URL to request
 * @param options - Request and limit options
 * @returns The response, with its body read and capped
 * @throws {BlockedTargetError} When a hop targets a refused address or scheme
 * @throws {RequestTimeoutError} When the exchange takes longer than `timeoutMs`
 * @throws {Error} On too many redirects or a network error; an abort rethrows the signal's reason
 */
export async function safeFetch(input: string | URL, options: SafeFetchOptions = {}): Promise<SafeFetchResponse> {
  const list = parseAllowlist(options.allowHosts);
  const resolve = options.resolve ?? defaultResolve;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const mapAbort = (err: unknown): unknown => {
    if (options.signal?.aborted) return options.signal.reason;
    if (timeoutSignal.aborted) return new RequestTimeoutError(timeoutMs);
    return err;
  };

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new BlockedTargetError(`Invalid URL: ${String(input)}`);
  }
  let method = (options.method ?? "GET").toUpperCase();
  let body = method === "GET" || method === "HEAD" ? undefined : options.body;
  const headers = new Headers(options.headers);
  const unverifiedOrigin = options.allowSelfSigned ? url.origin : undefined;

  for (let hop = 0; ; hop++) {
    const addresses = await resolveTargets(url, list, resolve);
    let res: Response;
    try {
      res = await fetchPinned(url, addresses, { method, headers, body, signal }, url.origin === unverifiedOrigin);
    } catch (err) {
      throw mapAbort(err);
    }

    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location && maxRedirects > 0) {
      await res.body?.cancel().catch(() => {});
      if (hop >= maxRedirects) throw new Error(`Too many redirects (more than ${maxRedirects})`);
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new Error(`Invalid redirect location: ${location}`);
      }
      if (next.origin !== url.origin) {
        for (const h of [...CREDENTIAL_HEADERS, ...(options.credentialHeaders ?? [])]) headers.delete(h);
      }
      // 303 always, and 301/302 for POST, turn into a body-less GET (as browsers do).
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        if (method !== "HEAD") method = "GET";
        body = undefined;
        headers.delete("content-type");
        headers.delete("content-length");
      }
      url = next;
      continue;
    }

    let read: { body: Uint8Array; truncated: boolean };
    try {
      read = await readCapped(res, maxBytes);
    } catch (err) {
      throw mapAbort(err);
    }
    const bytes = read.body;
    return {
      status: res.status,
      statusText: res.statusText,
      ok: res.ok,
      headers: res.headers,
      url: url.href,
      body: bytes,
      truncated: read.truncated,
      text: () => new TextDecoder().decode(bytes),
    };
  }
}
