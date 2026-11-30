import { describe, expect, test } from "bun:test";
import type { StepExecutionContext } from "@ext/types";
import { createHttpRequestHandler } from "./http-request";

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
      const running = createHttpRequestHandler().execute({ url: server.url.href, method: "GET" }, ctx);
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

      await createHttpRequestHandler().execute(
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
