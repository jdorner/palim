import { describe, expect, test } from "bun:test";
import type { StepExecutionContext } from "@ext/types";
import { SELF_SIGNED_TEST_TLS } from "@src/utils/selfSignedTestTls";
import { createHttpRequestHandler, ERROR_BODY_EXCERPT_CHARS, MAX_RESPONSE_BYTES } from "./http-request";

/** The test servers listen on localhost, which only an allowlist lets through. */
const LOCAL = { allowHosts: () => ["localhost"] };

/**
 * Builds a minimal step context whose templates resolve to themselves.
 *
 * @param logs - Collects job log lines
 * @returns The context
 */
function plainCtx(logs: string[] = []): StepExecutionContext {
  return {
    resolveTemplate: async (template: string) => ({ resolved: template, warnings: [] }),
    jobLog: async (line: string) => {
      logs.push(line);
    },
  } as unknown as StepExecutionContext;
}

/**
 * Reads the top-level property names declared on a handler's `outputSchema`.
 *
 * The `outputSchema` is typed as `TSchema` on the handler; when it is a
 * `Type.Object(...)` it exposes a `.properties` map keyed by property name.
 *
 * @param outputSchema - The handler's declared output schema
 * @returns The sorted list of top-level property names (empty when none)
 */
function outputSchemaKeys(outputSchema: unknown): string[] {
  const properties = (outputSchema as { properties?: Record<string, unknown> }).properties ?? {};
  return Object.keys(properties).sort();
}

describe("createHttpRequestHandler", () => {
  const handler = createHttpRequestHandler();

  describe("outputSchema", () => {
    test("declares exactly the status and body top-level properties", () => {
      expect(handler.outputSchema).toBeDefined();
      expect(outputSchemaKeys(handler.outputSchema)).toEqual(["body", "status"]);
    });
  });
});

describe("http-request cancellation", () => {
  test("cancelling the step aborts a hanging request with the cancel reason", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const controller = new AbortController();
      const ctx = {
        resolveTemplate: async (template: string) => ({ resolved: template, warnings: [] }),
        jobLog: async () => {},
        signal: controller.signal,
      } as unknown as StepExecutionContext;
      const running = createHttpRequestHandler(LOCAL).execute({ url: server.url.href, method: "GET" }, ctx);
      setTimeout(() => controller.abort(new Error("Cancelled by alice")), 20);

      await expect(running).rejects.toThrow("Cancelled by alice");
    } finally {
      server.stop(true);
    }
  });
});

describe("http-request job log", () => {
  test("logs the URL template, never a secret resolved into the path or query", async () => {
    const requested: string[] = [];
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        requested.push(new URL(req.url).pathname + new URL(req.url).search);
        return new Response("ok");
      },
    });
    try {
      const logs: string[] = [];
      const ctx = {
        resolveTemplate: async (template: string) => ({
          resolved: template.replaceAll("{{secret.TOKEN}}", "s3cret").replace("{{base}}", server.url.origin),
          warnings: [],
        }),
        jobLog: async (line: string) => {
          logs.push(line);
        },
      } as unknown as StepExecutionContext;

      await createHttpRequestHandler(LOCAL).execute(
        { url: "{{base}}/bot{{secret.TOKEN}}/send?key={{secret.TOKEN}}", method: "GET" },
        ctx,
      );

      // The request itself used the resolved secret ...
      expect(requested).toEqual(["/bots3cret/send?key=s3cret"]);
      // ... the public job log only the template.
      expect(logs).toContain("GET {{base}}/bot{{secret.TOKEN}}/send?key={{secret.TOKEN}}");
      expect(logs.join("\n")).not.toContain("s3cret");
    } finally {
      server.stop(true);
    }
  });
});

describe("http-request SSRF protection", () => {
  test("refuses a loopback target without an allowlist entry", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("internal") });
    try {
      const running = createHttpRequestHandler().execute({ url: server.url.href, method: "GET" }, plainCtx());
      await expect(running).rejects.toThrow("Refusing to connect");
    } finally {
      server.stop(true);
    }
  });

  test("refuses the cloud metadata address even with other hosts allowed", async () => {
    const running = createHttpRequestHandler(LOCAL).execute(
      { url: "http://169.254.169.254/latest/meta-data/", method: "GET" },
      plainCtx(),
    );
    await expect(running).rejects.toThrow("Refusing to connect");
  });

  test("refuses a redirect to a private address", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => Response.redirect("http://10.0.0.1/admin", 302),
    });
    try {
      const running = createHttpRequestHandler(LOCAL).execute({ url: server.url.href, method: "GET" }, plainCtx());
      await expect(running).rejects.toThrow("Refusing to connect to 10.0.0.1");
    } finally {
      server.stop(true);
    }
  });
});

describe("http-request response limits", () => {
  test("keeps only the start of an error body in the failure reason", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response("E".repeat(50_000), { status: 500 }) });
    try {
      const running = createHttpRequestHandler(LOCAL).execute({ url: server.url.href, method: "GET" }, plainCtx());
      const err = await running.then(
        () => null,
        (e: unknown) => e as Error,
      );
      expect(err?.message).toStartWith("HTTP 500");
      expect(err?.message.length).toBeLessThan(ERROR_BODY_EXCERPT_CHARS + 200);
      expect(err?.message).toContain("more characters]");
    } finally {
      server.stop(true);
    }
  });

  test("fails on a body larger than the cap instead of storing it", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Response(new Uint8Array(MAX_RESPONSE_BYTES + 1)) });
    try {
      const running = createHttpRequestHandler(LOCAL).execute({ url: server.url.href, method: "GET" }, plainCtx());
      await expect(running).rejects.toThrow(`response body exceeds ${MAX_RESPONSE_BYTES} bytes`);
    } finally {
      server.stop(true);
    }
  });

  test("reports a timeout with the configured duration", async () => {
    const server = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
      const running = createHttpRequestHandler(LOCAL).execute(
        { url: server.url.href, method: "GET", timeout: 1000 },
        plainCtx(),
      );
      await expect(running).rejects.toThrow("HTTP request timed out after 1000ms");
    } finally {
      server.stop(true);
    }
  });

  test("returns a parsed JSON body", async () => {
    const server = Bun.serve({ port: 0, fetch: () => Response.json({ id: 7 }) });
    try {
      const result = await createHttpRequestHandler(LOCAL).execute(
        { url: server.url.href, method: "GET", responseFormat: "json" },
        plainCtx(),
      );
      expect(result).toEqual({ status: 200, body: { id: 7 } });
    } finally {
      server.stop(true);
    }
  });
});

describe("http-request with a connection", () => {
  /**
   * Builds a step context whose connection resolver hands out the given access.
   *
   * @param http - The connection's HTTP access, or undefined for a type without one
   * @param seen - Collects the resolver calls
   * @returns The context
   */
  function connectionCtx(
    http:
      | {
          baseUrl: string;
          headers: Record<string, string>;
          query: Record<string, string>;
          allowSelfSigned?: boolean;
          allowPrivateNetwork?: boolean;
        }
      | undefined,
    seen: Array<{ name: string; capabilities?: readonly string[] }> = [],
  ): StepExecutionContext {
    return {
      ...plainCtx(),
      resolveConnection: async (name: string, capabilities?: readonly string[]) => {
        seen.push({ name, capabilities });
        return { name, type: "http", authMode: "bearer", config: {}, secrets: {}, http };
      },
    } as unknown as StepExecutionContext;
  }

  test("joins the path to the base URL and signs the request; the base URL's own host may be private when allowed", async () => {
    const received: Array<{ path: string; auth: string | null; key: string | null }> = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (req) => {
        const url = new URL(req.url);
        received.push({
          path: url.pathname + url.search,
          auth: req.headers.get("authorization"),
          key: url.searchParams.get("k"),
        });
        return Response.json({ ok: true });
      },
    });
    try {
      const seen: Array<{ name: string; capabilities?: readonly string[] }> = [];
      const ctx = connectionCtx(
        {
          baseUrl: `http://127.0.0.1:${server.port}/v1`,
          headers: { Authorization: "Bearer s3cret" },
          query: { k: "q" },
          allowPrivateNetwork: true,
        },
        seen,
      );
      // No allowHosts: the connection allows its own host. The step's own
      // Authorization header is replaced by the connection's.
      const result = await createHttpRequestHandler().execute(
        {
          connection: "api",
          url: "/items?page=2",
          method: "GET",
          headers: { authorization: "Bearer mine" },
          responseFormat: "json",
        },
        ctx,
      );
      expect(result).toEqual({ status: 200, body: { ok: true } });
      expect(received).toEqual([{ path: "/v1/items?page=2&k=q", auth: "Bearer s3cret", key: "q" }]);
      expect(seen).toEqual([{ name: "api", capabilities: ["http"] }]);
    } finally {
      server.stop(true);
    }
  });

  test("refuses an internal base URL when the connection does not allow it", async () => {
    const ctx = connectionCtx({ baseUrl: "http://127.0.0.1:9", headers: {}, query: {} });
    await expect(
      createHttpRequestHandler().execute({ connection: "api", url: "/", method: "GET" }, ctx),
    ).rejects.toThrow("Allow internal network");
  });

  test("refuses a URL that leads away from the base URL", async () => {
    const ctx = connectionCtx({ baseUrl: "https://api.example.com", headers: {}, query: {} });
    await expect(
      createHttpRequestHandler().execute({ connection: "api", url: "https://evil.example/x", method: "GET" }, ctx),
    ).rejects.toThrow("leads away");
  });

  test("drops the connection's API key header on a redirect to another origin", async () => {
    let otherSawKey: string | null | undefined;
    // Dual-stack, so "localhost" reaches it whether it resolves to ::1 or 127.0.0.1.
    const other = Bun.serve({
      port: 0,
      hostname: "::",
      fetch: (req) => {
        otherSawKey = req.headers.get("x-api-key");
        return new Response("ok");
      },
    });
    // "localhost" and "127.0.0.1" are different origins on the same machine.
    const api = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.redirect(`http://localhost:${other.port}/landing`, 302),
    });
    try {
      const ctx = connectionCtx({
        baseUrl: `http://127.0.0.1:${api.port}`,
        headers: { "X-API-Key": "k" },
        query: {},
        allowPrivateNetwork: true,
      });
      const result = await createHttpRequestHandler(LOCAL).execute({ connection: "api", url: "/", method: "GET" }, ctx);
      expect((result as { status: number }).status).toBe(200);
      expect(otherSawKey).toBeNull();
    } finally {
      api.stop(true);
      other.stop(true);
    }
  });

  test("accepts a self-signed certificate only when the connection allows it", async () => {
    const secure = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      tls: SELF_SIGNED_TEST_TLS,
      fetch: () => Response.json({ ok: true }),
    });
    const send = (allowSelfSigned: boolean) =>
      createHttpRequestHandler().execute(
        { connection: "api", url: "/", method: "GET" },
        connectionCtx({
          baseUrl: `https://127.0.0.1:${secure.port}`,
          headers: {},
          query: {},
          allowSelfSigned,
          allowPrivateNetwork: true,
        }),
      );
    try {
      await expect(send(false)).rejects.toThrow("self signed certificate");
      expect(((await send(true)) as { status: number }).status).toBe(200);
    } finally {
      secure.stop(true);
    }
  });

  test("fails clearly without connection support or HTTP access", async () => {
    await expect(
      createHttpRequestHandler().execute({ connection: "api", url: "/", method: "GET" }, plainCtx()),
    ).rejects.toThrow("Connections are not available");
    await expect(
      createHttpRequestHandler().execute({ connection: "api", url: "/", method: "GET" }, connectionCtx(undefined)),
    ).rejects.toThrow("cannot sign in HTTP requests");
  });

  test("rejects a template as connection name (schema)", async () => {
    const ctx = connectionCtx({ baseUrl: "https://api.example.com", headers: {}, query: {} });
    await expect(
      createHttpRequestHandler().execute({ connection: "{{trigger.payload.c}}", url: "/", method: "GET" }, ctx),
    ).rejects.toThrow("Invalid http-request step configuration");
  });
});
