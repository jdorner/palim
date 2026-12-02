import { describe, expect, test } from "bun:test";
import type { StepExecutionContext } from "@ext/types";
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
