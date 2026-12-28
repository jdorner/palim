/**
 * Tests for the `web` skill script command.
 *
 * Uses a local HTTP server (Bun.serve) to mock target webpages.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CommandContext, ExecResult } from "just-bash";
import { EMPTY_BYTES, encodeUtf8ToBytes, InMemoryFs } from "just-bash";
import type { ConnectionRequest } from "../../../connectionRequest";
import { parseHeader } from "../../../curlArgs";
import {
  buildConnectionsCommand,
  buildCurlCommand,
  buildWebCommand,
  type ConnectionOutcome,
  parseHeaders,
} from "./web";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

/** The test servers listen on localhost, which only an allowlist lets through. */
const LOCAL = () => ["localhost"];

function makeCtx(): CommandContext {
  return { fs: new InMemoryFs(), cwd: "/home/user/work", env: new Map(), stdin: EMPTY_BYTES };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("web command", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let command: (args: string[], ctx: CommandContext) => Promise<ExecResult>;

  beforeEach(() => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname;

        // HTML page
        if (path === "/page") {
          const html = `<!DOCTYPE html>
<html>
<head><title>Test Page</title><style>body { color: red; }</style></head>
<body>
<nav><a href="/">Home</a></nav>
<h1>Hello World</h1>
<p>This is a <strong>test</strong> paragraph.</p>
<script>console.log("hidden")</script>
</body>
</html>`;
          return new Response(html, {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        }

        // Plain text
        if (path === "/plain") {
          return new Response("Just plain text content.", {
            headers: { "Content-Type": "text/plain" },
          });
        }

        // JSON response
        if (path === "/json") {
          return Response.json({ message: "hello", count: 42 });
        }

        // Large page (for truncation testing)
        if (path === "/large") {
          const body = "A".repeat(20000);
          return new Response(body, {
            headers: { "Content-Type": "text/plain" },
          });
        }

        // HTML entities
        if (path === "/entities") {
          const html = "<p>&amp; &lt;tag&gt; &quot;quoted&quot; &#39;apos&#39; &nbsp;space</p>";
          return new Response(html, {
            headers: { "Content-Type": "text/html" },
          });
        }

        // 404 error
        if (path === "/not-found") {
          return new Response("Not Found", { status: 404, statusText: "Not Found" });
        }

        // 500 error
        if (path === "/error") {
          return new Response("Internal Server Error", { status: 500, statusText: "Internal Server Error" });
        }

        // Redirect
        if (path === "/redirect") {
          return Response.redirect(`http://localhost:${server.port}/page`, 302);
        }

        // Redirect to the IPv6 loopback, which no test allowlist covers
        if (path === "/redirect-ip6") {
          return Response.redirect(`http://[::1]:${server.port}/page`, 302);
        }

        // Echo headers back as JSON (for header testing)
        if (path === "/echo-headers") {
          const headers: Record<string, string> = {};
          req.headers.forEach((value, key) => {
            headers[key] = value;
          });
          return Response.json(headers);
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    baseUrl = `http://localhost:${server.port}`;
    command = buildWebCommand({ defaultMaxLength: 12000, allowHosts: LOCAL });
  });

  afterEach(() => {
    server.stop();
  });

  // ---------------------------------------------------------------------------
  // Routing & help
  // ---------------------------------------------------------------------------

  describe("routing", () => {
    test("shows help when no subcommand given", async () => {
      const result = await command([], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Fetch and read webpages");
      expect(result.stdout).toContain("fetch");
    });

    test("shows help with --help flag", async () => {
      const result = await command(["--help"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("fetch");
    });

    test("shows fetch subcommand help", async () => {
      const result = await command(["fetch", "--help"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("url");
      expect(result.stdout).toContain("--max-length");
    });

    test("returns error for unknown subcommand", async () => {
      const result = await command(["unknown"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Unknown command");
    });
  });

  // ---------------------------------------------------------------------------
  // URL validation
  // ---------------------------------------------------------------------------

  describe("URL validation", () => {
    test("rejects URL without http:// or https://", async () => {
      const result = await command(["fetch", "ftp://example.com"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("URL must start with http:// or https://");
    });

    test("rejects bare domain without protocol", async () => {
      const result = await command(["fetch", "example.com"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("URL must start with http:// or https://");
    });

    test("accepts http:// URL", async () => {
      const result = await command(["fetch", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(0);
    });

    test("requires url argument", async () => {
      const result = await command(["fetch"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Missing required argument");
    });
  });

  // ---------------------------------------------------------------------------
  // HTML fetching and stripping
  // ---------------------------------------------------------------------------

  describe("HTML processing", () => {
    test("strips HTML tags and returns plain text", async () => {
      const result = await command(["fetch", `${baseUrl}/page`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Hello World");
      expect(result.stdout).toContain("test");
      expect(result.stdout).toContain("paragraph");
      expect(result.stdout).not.toContain("<h1>");
      expect(result.stdout).not.toContain("<p>");
      expect(result.stdout).not.toContain("<strong>");
    });

    test("removes script blocks", async () => {
      const result = await command(["fetch", `${baseUrl}/page`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toContain("console.log");
      expect(result.stdout).not.toContain("hidden");
    });

    test("removes style blocks", async () => {
      const result = await command(["fetch", `${baseUrl}/page`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toContain("color: red");
    });

    test("preserves nav content as markdown", async () => {
      const result = await command(["fetch", `${baseUrl}/page`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Home");
    });

    test("decodes HTML entities", async () => {
      const result = await command(["fetch", `${baseUrl}/entities`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("& <tag>");
      expect(result.stdout).toContain('"quoted"');
      expect(result.stdout).toContain("'apos'");
    });
  });

  // ---------------------------------------------------------------------------
  // Plain text and JSON
  // ---------------------------------------------------------------------------

  describe("non-HTML content", () => {
    test("returns plain text as-is", async () => {
      const result = await command(["fetch", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("Just plain text content.");
    });

    test("returns JSON as-is", async () => {
      const result = await command(["fetch", `${baseUrl}/json`], makeCtx());
      expect(result.exitCode).toBe(0);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.message).toBe("hello");
      expect(parsed.count).toBe(42);
    });
  });

  // ---------------------------------------------------------------------------
  // Truncation
  // ---------------------------------------------------------------------------

  describe("truncation", () => {
    test("truncates output exceeding default max length", async () => {
      const cmd = buildWebCommand({ defaultMaxLength: 100, allowHosts: LOCAL });
      const result = await cmd(["fetch", `${baseUrl}/large`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("[Truncated");
      expect(result.stdout).toContain("20000 total characters");
      expect(result.stdout).toContain("showing first 100");
    });

    test("respects custom --max-length option", async () => {
      const result = await command(["fetch", "--max-length", "50", `${baseUrl}/large`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("[Truncated");
      expect(result.stdout).toContain("showing first 50");
    });

    test("respects -m short option", async () => {
      const result = await command(["fetch", "-m", "75", `${baseUrl}/large`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("[Truncated");
      expect(result.stdout).toContain("showing first 75");
    });

    test("does not truncate when content is within limit", async () => {
      const result = await command(["fetch", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).not.toContain("[Truncated");
    });

    test("rejects invalid --max-length", async () => {
      const result = await command(["fetch", "--max-length", "abc", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--max-length must be a positive integer");
    });

    test("rejects zero --max-length", async () => {
      const result = await command(["fetch", "--max-length", "0", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--max-length must be a positive integer");
    });

    test("rejects negative --max-length", async () => {
      const result = await command(["fetch", "--max-length", "-5", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--max-length must be a positive integer");
    });
  });

  // ---------------------------------------------------------------------------
  // HTTP errors
  // ---------------------------------------------------------------------------

  describe("HTTP errors", () => {
    test("reports 404 errors", async () => {
      const result = await command(["fetch", `${baseUrl}/not-found`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("404");
    });

    test("reports 500 errors", async () => {
      const result = await command(["fetch", `${baseUrl}/error`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("500");
    });
  });

  // ---------------------------------------------------------------------------
  // Redirects
  // ---------------------------------------------------------------------------

  describe("redirects", () => {
    test("follows redirects and returns final content", async () => {
      const result = await command(["fetch", `${baseUrl}/redirect`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Hello World");
    });
  });

  // ---------------------------------------------------------------------------
  // Network errors
  // ---------------------------------------------------------------------------

  describe("network errors", () => {
    test("handles connection refused", async () => {
      const result = await command(["fetch", "http://localhost:1"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Error:");
    });
  });

  // ---------------------------------------------------------------------------
  // SSRF protection
  // ---------------------------------------------------------------------------

  describe("private targets", () => {
    test("refuses localhost without an allowlist entry", async () => {
      const result = await buildWebCommand()(["fetch", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Refusing to connect");
    });

    test("refuses the cloud metadata address", async () => {
      const result = await command(["fetch", "http://169.254.169.254/latest/meta-data/"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Refusing to connect");
    });

    test("refuses a redirect from an allowed host to a private one", async () => {
      const cmd = buildWebCommand({ allowHosts: () => ["127.0.0.1"] });
      expect((await cmd(["fetch", `http://127.0.0.1:${server.port}/plain`], makeCtx())).exitCode).toBe(0);

      // The redirect goes to [::1], which the allowlist does not cover.
      const result = await cmd(["fetch", `http://127.0.0.1:${server.port}/redirect-ip6`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Refusing to connect to ::1");
    });

    test("reads the allowlist on every request", async () => {
      let allowed: string[] = [];
      const cmd = buildWebCommand({ allowHosts: () => allowed });
      expect((await cmd(["fetch", `${baseUrl}/plain`], makeCtx())).exitCode).toBe(1);
      allowed = ["localhost"];
      expect((await cmd(["fetch", `${baseUrl}/plain`], makeCtx())).exitCode).toBe(0);
    });

    test("curl refuses localhost without an allowlist entry", async () => {
      const result = await buildCurlCommand()([`${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("curl: Refusing to connect");
    });
  });

  // ---------------------------------------------------------------------------
  // Custom headers
  // ---------------------------------------------------------------------------

  describe("custom headers", () => {
    test("sends a single custom header", async () => {
      const result = await command(
        ["fetch", "-H", "Authorization: Bearer token123", `${baseUrl}/echo-headers`],
        makeCtx(),
      );
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers.authorization).toBe("Bearer token123");
    });

    test("sends multiple headers via repeated -H", async () => {
      const result = await command(
        ["fetch", "-H", "X-Api-Key: abc123", "-H", "X-Custom: hello", `${baseUrl}/echo-headers`],
        makeCtx(),
      );
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers["x-api-key"]).toBe("abc123");
      expect(headers["x-custom"]).toBe("hello");
    });

    test("custom User-Agent header is ignored (stealth UA always used)", async () => {
      const result = await command(
        ["fetch", "--header", "User-Agent: CustomBot/1.0", `${baseUrl}/echo-headers`],
        makeCtx(),
      );
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers["user-agent"]).not.toBe("CustomBot/1.0");
    });

    test("rejects malformed header (no colon)", async () => {
      const result = await command(["fetch", "-H", "InvalidHeader", `${baseUrl}/echo-headers`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Invalid header format");
      expect(result.stderr).toContain("InvalidHeader");
    });

    test("works with --max-length and headers together", async () => {
      const result = await command(
        ["fetch", "-H", "Authorization: Bearer xyz", "--max-length", "5000", `${baseUrl}/echo-headers`],
        makeCtx(),
      );
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers.authorization).toBe("Bearer xyz");
    });

    test("handles header value with colons (e.g. URLs)", async () => {
      const result = await command(
        ["fetch", "-H", "X-Callback: https://example.com:8080/path", `${baseUrl}/echo-headers`],
        makeCtx(),
      );
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers["x-callback"]).toBe("https://example.com:8080/path");
    });

    test("shows header option in subcommand help", async () => {
      const result = await command(["fetch", "--help"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("--header");
      expect(result.stdout).toContain("-H");
    });
  });
});

// ---------------------------------------------------------------------------
// Unit tests for header parsing helpers
// ---------------------------------------------------------------------------

describe("parseHeader", () => {
  test("parses valid header", () => {
    expect(parseHeader("Authorization: Bearer abc")).toEqual(["Authorization", "Bearer abc"]);
  });

  test("trims whitespace around name and value", () => {
    expect(parseHeader("  X-Key  :  some value  ")).toEqual(["X-Key", "some value"]);
  });

  test("handles value with colons", () => {
    expect(parseHeader("X-Url: https://example.com:443/path")).toEqual(["X-Url", "https://example.com:443/path"]);
  });

  test("returns null for missing colon", () => {
    expect(parseHeader("NoColonHere")).toBeNull();
  });

  test("returns null for colon at start (empty name)", () => {
    expect(parseHeader(": value")).toBeNull();
  });

  test("allows empty value", () => {
    expect(parseHeader("X-Empty:")).toEqual(["X-Empty", ""]);
  });
});

describe("parseHeaders", () => {
  test("parses multiple semicolon-separated headers", () => {
    const { headers, errors } = parseHeaders("A: 1;B: 2;C: 3");
    expect(headers).toEqual({ A: "1", B: "2", C: "3" });
    expect(errors).toEqual([]);
  });

  test("trims whitespace around semicolons", () => {
    const { headers, errors } = parseHeaders("  A: 1 ; B: 2 ");
    expect(headers).toEqual({ A: "1", B: "2" });
    expect(errors).toEqual([]);
  });

  test("reports malformed entries as errors", () => {
    const { headers, errors } = parseHeaders("A: 1;bad;B: 2");
    expect(headers).toEqual({ A: "1", B: "2" });
    expect(errors).toEqual(["bad"]);
  });

  test("handles empty input", () => {
    const { headers, errors } = parseHeaders("");
    expect(headers).toEqual({});
    expect(errors).toEqual([]);
  });

  test("handles single header without semicolons", () => {
    const { headers, errors } = parseHeaders("Authorization: Bearer token");
    expect(headers).toEqual({ Authorization: "Bearer token" });
    expect(errors).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// curl command tests
// ---------------------------------------------------------------------------

describe("curl command", () => {
  let server: ReturnType<typeof Bun.serve>;
  let baseUrl: string;
  let curl: (args: string[], ctx: CommandContext) => Promise<ExecResult>;

  beforeEach(() => {
    server = Bun.serve({
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        const path = url.pathname;

        if (path === "/page") {
          const html = `<!DOCTYPE html>
<html>
<head><title>Test</title><style>body{}</style></head>
<body><h1>Hello Curl</h1><p>Works great.</p><script>x()</script></body>
</html>`;
          return new Response(html, { headers: { "Content-Type": "text/html" } });
        }

        if (path === "/plain") {
          return new Response("plain text response", { headers: { "Content-Type": "text/plain" } });
        }

        if (path === "/json") {
          return Response.json({ ok: true });
        }

        if (path === "/large") {
          return new Response("X".repeat(20000), { headers: { "Content-Type": "text/plain" } });
        }

        if (path === "/echo-headers") {
          const headers: Record<string, string> = {};
          req.headers.forEach((value, key) => {
            headers[key] = value;
          });
          return Response.json(headers);
        }

        if (path === "/redirect") {
          return Response.redirect(`http://localhost:${server.port}/plain`, 302);
        }

        if (path === "/not-found") {
          return new Response("Not Found", { status: 404 });
        }

        return new Response("Not Found", { status: 404 });
      },
    });

    baseUrl = `http://localhost:${server.port}`;
    curl = buildCurlCommand({ defaultMaxLength: 12000, allowHosts: LOCAL });
  });

  afterEach(() => {
    server.stop();
  });

  describe("basic fetching", () => {
    test("fetches plain text", async () => {
      const result = await curl([`${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("plain text response");
    });

    test("fetches HTML and converts to markdown", async () => {
      const result = await curl([`${baseUrl}/page`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Hello Curl");
      expect(result.stdout).toContain("Works great.");
      expect(result.stdout).not.toContain("<h1>");
      expect(result.stdout).not.toContain("<script>");
    });

    test("fetches JSON as-is", async () => {
      const result = await curl([`${baseUrl}/json`], makeCtx());
      expect(result.exitCode).toBe(0);
      const parsed = JSON.parse(result.stdout);
      expect(parsed.ok).toBe(true);
    });

    test("follows redirects by default", async () => {
      const result = await curl([`${baseUrl}/redirect`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("plain text response");
    });
  });

  describe("URL validation", () => {
    test("errors when no URL is given", async () => {
      const result = await curl([], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("no URL specified");
    });

    test("rejects URL without protocol", async () => {
      const result = await curl(["example.com"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("URL must start with http:// or https://");
    });

    test("rejects ftp:// protocol", async () => {
      const result = await curl(["ftp://example.com"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("URL must start with http:// or https://");
    });
  });

  describe("headers (-H)", () => {
    test("sends a custom header", async () => {
      const result = await curl(["-H", "Authorization: Bearer secret", `${baseUrl}/echo-headers`], makeCtx());
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers.authorization).toBe("Bearer secret");
    });

    test("sends multiple headers", async () => {
      const result = await curl(["-H", "X-One: 1", "-H", "X-Two: 2", `${baseUrl}/echo-headers`], makeCtx());
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers["x-one"]).toBe("1");
      expect(headers["x-two"]).toBe("2");
    });

    test("errors on -H without value", async () => {
      const result = await curl(["-H"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("option -H requires a value");
    });

    test("errors on malformed header", async () => {
      const result = await curl(["-H", "NoColon", `${baseUrl}/echo-headers`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("bad header format");
    });

    test("ignores custom User-Agent (stealth UA always used)", async () => {
      const result = await curl(["-H", "User-Agent: MyBot/1.0", `${baseUrl}/echo-headers`], makeCtx());
      expect(result.exitCode).toBe(0);
      const headers = JSON.parse(result.stdout);
      expect(headers["user-agent"]).not.toBe("MyBot/1.0");
    });
  });

  describe("truncation (--max-length)", () => {
    test("truncates output exceeding default max length", async () => {
      const shortCurl = buildCurlCommand({ defaultMaxLength: 100, allowHosts: LOCAL });
      const result = await shortCurl([`${baseUrl}/large`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("[Truncated");
      expect(result.stdout).toContain("showing first 100");
    });

    test("respects --max-length flag", async () => {
      const result = await curl(["--max-length", "50", `${baseUrl}/large`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("[Truncated");
      expect(result.stdout).toContain("showing first 50");
    });

    test("errors on invalid --max-length", async () => {
      const result = await curl(["--max-length", "abc", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--max-length must be a positive integer");
    });

    test("errors on --max-length without value", async () => {
      const result = await curl(["--max-length"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--max-length requires a value");
    });
  });

  describe("flags", () => {
    test("-s (silent) suppresses output file message", async () => {
      // silent flag alone doesn't change stdout for normal fetches
      const result = await curl(["-s", `${baseUrl}/plain`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("plain text response");
    });

    test("-L (location) is accepted without error", async () => {
      const result = await curl(["-L", `${baseUrl}/redirect`], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("plain text response");
    });

    test("-o without value errors", async () => {
      const result = await curl(["-o"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("option -o requires a filename");
    });
  });

  describe("help", () => {
    test("shows help with --help", async () => {
      const result = await curl(["--help"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Usage: curl");
      expect(result.stdout).toContain("--header");
      expect(result.stdout).toContain("--max-length");
      expect(result.stdout).toContain("--output");
    });

    test("shows help with -h", async () => {
      const result = await curl(["-h"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("Usage: curl");
    });
  });

  describe("error handling", () => {
    test("reports HTTP errors", async () => {
      const result = await curl([`${baseUrl}/not-found`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("404");
    });

    test("handles connection refused", async () => {
      const result = await curl(["http://localhost:1"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("curl:");
    });
  });

  describe("HTTP method (-X)", () => {
    let methodServer: ReturnType<typeof Bun.serve>;
    let methodBaseUrl: string;

    beforeEach(() => {
      methodServer = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          const path = url.pathname;

          if (path === "/echo") {
            const body = req.body ? await req.text() : "";
            return Response.json({
              method: req.method,
              body,
              contentType: req.headers.get("content-type") ?? "",
            });
          }

          return new Response("Not Found", { status: 404 });
        },
      });
      methodBaseUrl = `http://localhost:${methodServer.port}`;
    });

    afterEach(() => {
      methodServer.stop();
    });

    test("defaults to GET without -X", async () => {
      const result = await curl([`${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("GET");
    });

    test("sends POST request with -X POST", async () => {
      const result = await curl(["-X", "POST", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
    });

    test("sends PUT request with -X PUT", async () => {
      const result = await curl(["-X", "PUT", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("PUT");
    });

    test("sends PATCH request with -X PATCH", async () => {
      const result = await curl(["-X", "PATCH", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("PATCH");
    });

    test("sends DELETE request with -X DELETE", async () => {
      const result = await curl(["-X", "DELETE", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("DELETE");
    });

    test("method is case-insensitive", async () => {
      const result = await curl(["-X", "post", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
    });

    test("accepts --request as long form", async () => {
      const result = await curl(["--request", "POST", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
    });

    test("errors on -X without value", async () => {
      const result = await curl(["-X"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("option -X requires a value");
    });

    test("errors on unsupported method", async () => {
      const result = await curl(["-X", "INVALID", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("unsupported method");
    });
  });

  describe("request body (-d)", () => {
    let methodServer: ReturnType<typeof Bun.serve>;
    let methodBaseUrl: string;

    beforeEach(() => {
      methodServer = Bun.serve({
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          const path = url.pathname;

          if (path === "/echo") {
            const body = req.body ? await req.text() : "";
            return Response.json({
              method: req.method,
              body,
              contentType: req.headers.get("content-type") ?? "",
            });
          }

          return new Response("Not Found", { status: 404 });
        },
      });
      methodBaseUrl = `http://localhost:${methodServer.port}`;
    });

    afterEach(() => {
      methodServer.stop();
    });

    test("sends request body with -d", async () => {
      const result = await curl(["-X", "POST", "-d", '{"key":"value"}', `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
      expect(data.body).toBe('{"key":"value"}');
    });

    test("-d implies POST if -X not set", async () => {
      const result = await curl(["-d", "name=test", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
      expect(data.body).toBe("name=test");
    });

    test("-d with explicit -X PUT sends PUT", async () => {
      const result = await curl(["-X", "PUT", "-d", "data=hello", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("PUT");
      expect(data.body).toBe("data=hello");
    });

    test("multiple -d values are concatenated with &", async () => {
      const result = await curl(["-X", "POST", "-d", "a=1", "-d", "b=2", `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.body).toBe("a=1&b=2");
    });

    test("--data-raw works same as -d", async () => {
      const result = await curl(["--data-raw", '{"json":true}', `${methodBaseUrl}/echo`], makeCtx());
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
      expect(data.body).toBe('{"json":true}');
    });

    test("errors on -d without value", async () => {
      const result = await curl(["-d"], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("option -d requires a value");
    });

    test("-d with custom Content-Type header", async () => {
      const result = await curl(
        ["-X", "POST", "-H", "Content-Type: application/json", "-d", '{"x":1}', `${methodBaseUrl}/echo`],
        makeCtx(),
      );
      expect(result.exitCode).toBe(0);
      const data = JSON.parse(result.stdout);
      expect(data.method).toBe("POST");
      expect(data.body).toBe('{"x":1}');
      expect(data.contentType).toBe("application/json");
    });
  });

  describe("sends what was asked for, or nothing", () => {
    let echoServer: ReturnType<typeof Bun.serve>;
    let url: string;
    let requests: { method: string; body: string; headers: Headers }[];

    beforeEach(() => {
      requests = [];
      echoServer = Bun.serve({
        port: 0,
        async fetch(req) {
          requests.push({ method: req.method, body: await req.text(), headers: req.headers });
          return new Response("ok");
        },
      });
      url = `http://localhost:${echoServer.port}/`;
    });

    afterEach(() => {
      echoServer.stop();
    });

    test("--json posts the data with JSON headers", async () => {
      const result = await curl(["--json", '{"a":1}', url], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]!.method).toBe("POST");
      expect(requests[0]!.body).toBe('{"a":1}');
      expect(requests[0]!.headers.get("content-type")).toBe("application/json");
      expect(requests[0]!.headers.get("accept")).toBe("application/json");
    });

    test("--json keeps a given Content-Type", async () => {
      await curl(["-H", "content-type: application/ld+json", "--json", "{}", url], makeCtx());
      expect(requests[0]!.headers.get("content-type")).toBe("application/ld+json");
    });

    test.each([["-d"], ["--data-raw"], ["--data-binary"]])(
      "%s sends a form unless a Content-Type is given",
      async (option) => {
        await curl([option, "a=1", url], makeCtx());
        await curl([option, "{}", "-H", "content-type: application/json", url], makeCtx());
        expect(requests.map((r) => r.headers.get("content-type"))).toEqual([
          "application/x-www-form-urlencoded",
          "application/json",
        ]);
      },
    );

    test("a request without a body has no Content-Type", async () => {
      await curl([url], makeCtx());
      expect(requests[0]!.headers.get("content-type")).toBeNull();
    });

    test("options after the URL count too", async () => {
      await curl([url, "--data-binary", "x", "-XPUT"], makeCtx());
      expect(requests[0]).toMatchObject({ method: "PUT", body: "x" });
    });

    test("an empty -d posts an empty body", async () => {
      expect((await curl(["-d", "", url], makeCtx())).exitCode).toBe(0);
      expect(requests[0]).toMatchObject({ method: "POST", body: "" });
    });

    test.each([
      [["-sL"]],
      [["-sSfL"]],
      [["--fail"]],
      [["--compressed"]],
      [["-m", "30"]],
      [["--connect-timeout", "5"]],
      [["-A", "Bot/1.0"]],
    ])("%j before the URL sends a plain GET", async (options) => {
      const result = await curl([...options, url], makeCtx());
      expect(result).toEqual({ exitCode: 0, stdout: "ok", stderr: "" });
      expect(requests[0]).toMatchObject({ method: "GET", body: "" });
    });

    test("joined short options may end in one with a value", async () => {
      await curl(["-sXPATCH", "-dname=x", url], makeCtx());
      expect(requests[0]).toMatchObject({ method: "PATCH", body: "name=x" });
    });

    test.each([
      [["-u", "a:b"], "-u"],
      [["--form", "a=b"], "--form"],
      [["-sk"], "-k"],
      [["--max-length=5"], "--max-length=5"],
    ])("%j is refused and nothing is sent", async (options, shown) => {
      for (const args of [
        [...options, url],
        [url, ...options],
      ]) {
        const result = await curl(args, makeCtx());
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain(`option ${shown} is not supported`);
      }
      expect(requests).toHaveLength(0);
    });

    test("a second URL is refused and nothing is sent", async () => {
      const result = await curl([url, `${url}b`], makeCtx());
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("only one URL per call");
      expect(requests).toHaveLength(0);
    });

    test("@file sends the file: -d without line breaks, --data-binary and --json unchanged", async () => {
      const ctx = makeCtx();
      await ctx.fs.writeFile("/home/user/work/data.json", '{\n"a": "ä"\r\n}\n');
      await curl(["-d", "@data.json", url], ctx);
      await curl(["--data-binary", "@data.json", url], ctx);
      await curl(["--json", "@/home/user/work/data.json", url], ctx);
      expect(requests.map((r) => r.body)).toEqual(['{"a": "ä"}', '{\n"a": "ä"\r\n}\n', '{\n"a": "ä"\r\n}\n']);
    });

    test("@- sends stdin", async () => {
      await curl(["--json", "@-", url], { ...makeCtx(), stdin: encodeUtf8ToBytes('{"a":"ä"}') });
      expect(requests[0]!.body).toBe('{"a":"ä"}');
    });

    test("--data-raw sends a leading @ as text", async () => {
      await curl(["--data-raw", "@home", url], makeCtx());
      expect(requests[0]!.body).toBe("@home");
    });

    test("a missing or binary file is refused and nothing is sent", async () => {
      const ctx = makeCtx();
      await ctx.fs.writeFile("/home/user/work/image.png", new Uint8Array([0x89, 0x50, 0xff, 0xfe]));
      const missing = await curl(["-d", "@missing.json", url], ctx);
      expect(missing.exitCode).toBe(1);
      expect(missing.stderr).toContain("failed to read missing.json");
      const binary = await curl(["--data-binary", "@image.png", url], ctx);
      expect(binary.exitCode).toBe(1);
      expect(binary.stderr).toContain("image.png is not UTF-8 text");
      expect(requests).toHaveLength(0);
    });
  });

  describe("help includes method and data options", () => {
    test("help mentions -X", async () => {
      const result = await curl(["--help"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("-X");
      expect(result.stdout).toContain("--request");
    });

    test("help mentions -d", async () => {
      const result = await curl(["--help"], makeCtx());
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain("-d");
      expect(result.stdout).toContain("--data");
    });
  });
});

describe("curl --connection", () => {
  function curlWith(answer: ConnectionOutcome, sent: ConnectionRequest[] = []) {
    return buildCurlCommand({
      connectionRequest: async (request) => {
        sent.push(request);
        return answer;
      },
    });
  }

  const ok = (body: string, contentType = "application/json"): ConnectionOutcome => ({
    ok: true,
    response: { status: 200, statusText: "OK", contentType, body, truncated: false },
  });

  test("hands the request to the host with the path, method, headers and body", async () => {
    const sent: ConnectionRequest[] = [];
    const curl = curlWith(ok('{"id":1}'), sent);
    const result = await curl(
      ["--connection", "gitea", "-X", "POST", "-H", "Content-Type: application/json", "-d", '{"a":1}', "/api/v1/repos"],
      makeCtx(),
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('{"id":1}');
    expect(sent).toEqual([
      {
        connection: "gitea",
        path: "/api/v1/repos",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: '{"a":1}',
      },
    ]);
  });

  test("defaults to GET without a body and accepts a path instead of a URL", async () => {
    const sent: ConnectionRequest[] = [];
    const result = await curlWith(ok("[]"), sent)(["--connection", "gitea", "repos"], makeCtx());
    expect(result.exitCode).toBe(0);
    expect(sent[0]).toEqual({ connection: "gitea", path: "repos", method: "GET", headers: {} });
  });

  test("converts an HTML answer to markdown", async () => {
    const result = await curlWith(ok("<h1>Title</h1>", "text/html"))(["--connection", "c", "/"], makeCtx());
    expect(result.stdout).toContain("Title");
    expect(result.stdout).not.toContain("<h1>");
  });

  test("shows the status line and the start of the body for a non-2xx answer", async () => {
    const answer: ConnectionOutcome = {
      ok: true,
      response: {
        status: 404,
        statusText: "Not Found",
        contentType: "application/json",
        body: '{"message":"repo not found"}',
        truncated: false,
      },
    };
    const result = await curlWith(answer)(["--connection", "gitea", "/repos/x"], makeCtx());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('curl: HTTP 404 Not Found: {"message":"repo not found"}');
  });

  test("shows the host's refusal", async () => {
    const answer: ConnectionOutcome = { ok: false, error: '"agent:sandbox" may not use connection "gitea"' };
    const result = await curlWith(answer)(["--connection", "gitea", "/repos"], makeCtx());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('curl: "agent:sandbox" may not use connection "gitea"');
  });

  test("is refused without a host-side provider", async () => {
    const result = await buildCurlCommand()(["--connection", "gitea", "/repos"], makeCtx());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("connections are not available");
  });

  test("sends --json through the connection, and nothing for an unknown option", async () => {
    const sent: ConnectionRequest[] = [];
    const curl = curlWith(ok("{}"), sent);
    await curl(["--connection", "gitea", "--json", '{"a":1}', "/issues"], makeCtx());
    expect((await curl(["--connection", "gitea", "/issues", "--form", "a=b"], makeCtx())).exitCode).toBe(1);
    expect(sent).toEqual([
      {
        connection: "gitea",
        path: "/issues",
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: '{"a":1}',
      },
    ]);
  });

  test("needs a connection name", async () => {
    const result = await curlWith(ok(""))(["--connection"], makeCtx());
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("requires a connection name");
  });
});

describe("connections list", () => {
  test("lists the connections with type, status, base URL and description", async () => {
    const command = buildConnectionsCommand({
      listConnections: async () => [
        { name: "gitea", type: "http", description: "Git server", baseUrl: "https://git.example", status: "ok" },
        { name: "graph", type: "microsoft", description: "", baseUrl: "", status: "untested" },
      ],
    });
    const result = await command(["list"], makeCtx());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("gitea (http, ok) https://git.example - Git server\ngraph (microsoft, untested)");
  });

  test("says how to open a connection when there is none", async () => {
    const result = await buildConnectionsCommand({ listConnections: async () => [] })(["list"], makeCtx());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("consumer `agent:sandbox`");
  });
});
