/**
 * HTTP Request step type handler.
 *
 * Makes outbound HTTP requests with support for:
 * - Configurable HTTP method (GET, POST, PUT, PATCH, DELETE, HEAD)
 * - Custom headers (key-value pairs, supports template expressions)
 * - Request body with template resolution
 * - Configurable timeout
 * - Response format selection (json or text)
 * - Expected status code validation
 * - SSRF protection via the SDK's `safeFetch`: private, loopback and
 *   link-local targets are refused on every redirect hop unless allowlisted
 *   in the extension's `allowHosts` setting; the body is capped at 10 MiB
 *
 * - Optional `connection` (capability `http`): the URL becomes a path below
 *   the connection's base URL and the connection's auth headers and query
 *   parameters are added; a path that leads to another origin is refused
 *
 * When `responseFormat` is `"json"`, the response body is parsed and returned
 * as a structured object, enabling downstream steps to access fields via
 * `{{steps.<slug>.result.<path>}}` expressions.
 */

import { connectionField, connectionUrl, formatValidationErrors, RequestTimeoutError, safeFetch } from "@ext/sdk";
import type { StepExecutionContext, StepTypeHandler } from "@ext/types";
import { Type } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

/** Capability a connection needs to sign in an http-request step. */
const HTTP_CAPABILITY = "http";

/** TypeBox schema for the http-request step configuration. */
const HttpRequestStepConfigSchema = Type.Object({
  connection: Type.Optional(
    connectionField({
      capabilities: [HTTP_CAPABILITY],
      description:
        "Connection that signs in the request (set up on the Connections page). The URL is then a path relative to the connection's base URL.",
    }),
  ),
  url: Type.String({
    title: "URL",
    description:
      "Request URL, or with a connection a path relative to its base URL (e.g. /users/42). Supports {{template}} expressions.",
    minLength: 1,
  }),
  method: Type.Optional(
    Type.Union(
      [
        Type.Literal("GET"),
        Type.Literal("POST"),
        Type.Literal("PUT"),
        Type.Literal("PATCH"),
        Type.Literal("DELETE"),
        Type.Literal("HEAD"),
      ],
      {
        title: "Method",
        description: "HTTP method to use.",
        default: "POST",
      },
    ),
  ),
  headers: Type.Optional(
    Type.Record(Type.String(), Type.String(), {
      title: "Headers",
      description: "Custom request headers (key-value). Values support {{template}} expressions.",
    }),
  ),
  body: Type.Optional(
    Type.String({
      title: "Body",
      description: "Request body. Supports {{template}} expressions.",
      multiline: true,
    }),
  ),
  timeout: Type.Optional(
    Type.Number({
      title: "Timeout (ms)",
      description: "Request timeout in milliseconds. Default: 30000.",
      default: 30000,
      minimum: 1000,
      maximum: 300000,
    }),
  ),
  responseFormat: Type.Optional(
    Type.Union([Type.Literal("json"), Type.Literal("text")], {
      title: "Response Format",
      description: "How to parse the response. 'json' enables dot-path access in downstream steps.",
      default: "text",
    }),
  ),
  expectedStatus: Type.Optional(
    Type.Array(Type.Number(), {
      title: "Expected Status Codes",
      description: "Acceptable HTTP status codes. If empty, any 2xx is accepted.",
    }),
  ),
});

/** Cap on the response body; a larger response fails the step (it would land in the run blob). */
export const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/** Characters of an error body kept in the failure reason. */
export const ERROR_BODY_EXCERPT_CHARS = 2000;

/**
 * Shortens an error response body for the failure reason.
 *
 * @param text - The response body
 * @returns The first {@link ERROR_BODY_EXCERPT_CHARS} characters, with a note when cut
 */
function errorExcerpt(text: string): string {
  if (text.length <= ERROR_BODY_EXCERPT_CHARS) return text;
  return `${text.slice(0, ERROR_BODY_EXCERPT_CHARS)}… [${text.length - ERROR_BODY_EXCERPT_CHARS} more characters]`;
}

/** Options for {@link createHttpRequestHandler}. */
export interface HttpRequestHandlerOptions {
  /**
   * Returns the internal hosts an administrator allows (the extension's
   * `allowHosts` setting), read per request. Without it, every private or
   * loopback target is refused.
   */
  allowHosts?: () => readonly string[];
}

/**
 * Reads the allowlist from the options.
 *
 * @param options - Handler options
 * @returns The allowlist entries; `[]` when none or the provider fails
 */
async function allowHostsOf(options: HttpRequestHandlerOptions): Promise<readonly string[]> {
  try {
    return options.allowHosts?.() ?? [];
  } catch {
    return [];
  }
}

/** Result shape returned by the http-request step. */
interface HttpRequestResult {
  /** HTTP status code of the response. */
  status: number;
  /** Response body (string or parsed JSON depending on responseFormat). */
  body: unknown;
}

/**
 * Creates the HTTP Request step type handler.
 *
 * @param options - Allowlist provider for intentional internal targets
 * @returns A {@link StepTypeHandler} for the `http-request` step type
 */
export function createHttpRequestHandler(options: HttpRequestHandlerOptions = {}): StepTypeHandler {
  return {
    schema: HttpRequestStepConfigSchema,
    outputSchema: Type.Object({
      status: Type.Number({ description: "HTTP status code of the response." }),
      body: Type.Unknown({
        description: "Response body (parsed JSON when responseFormat is 'json', else text).",
      }),
    }),
    label: "HTTP Request",
    description: "Sends an HTTP request and returns the response status and body.",
    icon: "GlobeIcon",

    async execute(stepDef: Record<string, unknown>, ctx: StepExecutionContext): Promise<HttpRequestResult> {
      const { slug: _slug, type: _type, outputSchema: _os, ...configFields } = stepDef;

      if (!Value.Check(HttpRequestStepConfigSchema, configFields)) {
        const errorMsg = formatValidationErrors(HttpRequestStepConfigSchema, configFields);
        throw new Error(`Invalid http-request step configuration: ${errorMsg}`);
      }

      const config = configFields as {
        connection?: string;
        url: string;
        method?: string;
        headers?: Record<string, string>;
        body?: string;
        timeout?: number;
        responseFormat?: string;
        expectedStatus?: number[];
      };

      // Resolve template expressions in the URL
      const { resolved: url, warnings: urlWarnings } = await ctx.resolveTemplate(config.url);
      for (const w of urlWarnings) {
        await ctx.jobLog(`Warning (url): ${w}`);
      }

      const method = config.method ?? "POST";
      const timeout = config.timeout ?? 30000;
      const responseFormat = config.responseFormat ?? "text";

      // Resolve headers with template expressions
      const headers: Record<string, string> = {};
      if (config.headers) {
        for (const [key, value] of Object.entries(config.headers)) {
          const { resolved } = await ctx.resolveTemplate(value);
          headers[key] = resolved;
        }
      }

      // With a connection, the URL is a path below its base URL and the
      // connection's auth replaces same-named headers of the step.
      let target: string | URL = url;
      const connectionHosts: string[] = [];
      const credentialHeaders: string[] = [];
      let allowSelfSigned = false;
      if (config.connection) {
        if (!ctx.resolveConnection) throw new Error("Connections are not available in this context");
        const connection = await ctx.resolveConnection(config.connection, [HTTP_CAPABILITY]);
        if (!connection.http) {
          throw new Error(`Connection "${config.connection}" cannot sign in HTTP requests`);
        }
        target = connectionUrl(connection.http.baseUrl, url, connection.http.query);
        for (const [name, value] of Object.entries(connection.http.headers)) {
          for (const key of Object.keys(headers)) {
            if (key.toLowerCase() === name.toLowerCase()) delete headers[key];
          }
          headers[name] = value;
          credentialHeaders.push(name);
        }
        // The base URL's host may be internal: whoever may change connections chose it.
        connectionHosts.push(target.hostname);
        allowSelfSigned = connection.http.allowSelfSigned === true;
      }

      // Default Content-Type for requests with a body
      if (config.body && !headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
      }

      // Resolve body template
      let body: string | undefined;
      if (config.body) {
        const { resolved, warnings } = await ctx.resolveTemplate(config.body);
        for (const w of warnings) {
          await ctx.jobLog(`Warning (body): ${w}`);
        }
        body = resolved;
      }

      // Log the URL template, not the resolved URL: job logs are visible to every
      // signed-in user, and a resolved secret can sit in the query string or the
      // path (e.g. `/bot<token>/`). The template shows only `{{secret.X}}` references.
      await ctx.jobLog(`${method} ${config.url}${config.connection ? ` (connection ${config.connection})` : ""}`);

      // safeFetch refuses private targets on every hop, caps the body and maps
      // a timeout to an error; cancelling the step aborts with its reason.
      const response = await safeFetch(target, {
        method,
        headers,
        body,
        signal: ctx.signal,
        timeoutMs: timeout,
        maxBytes: MAX_RESPONSE_BYTES,
        allowHosts: [...(await allowHostsOf(options)), ...connectionHosts],
        credentialHeaders,
        allowSelfSigned,
      }).catch((err: unknown) => {
        if (err instanceof RequestTimeoutError) {
          throw new Error(`HTTP request timed out after ${timeout}ms`);
        }
        throw err;
      });

      // Validate status code. The failure reason and job log are readable by
      // every signed-in user, so only the start of an error body goes there.
      const expectedStatuses = config.expectedStatus;
      const statusLine = `HTTP ${response.status} ${response.statusText}`;
      if (expectedStatuses && expectedStatuses.length > 0) {
        if (!expectedStatuses.includes(response.status)) {
          throw new Error(`${statusLine} (expected ${expectedStatuses.join("|")}): ${errorExcerpt(response.text())}`);
        }
      } else if (!response.ok) {
        throw new Error(`${statusLine}: ${errorExcerpt(response.text())}`);
      }

      if (response.truncated) {
        throw new Error(`${statusLine}: response body exceeds ${MAX_RESPONSE_BYTES} bytes`);
      }

      // Parse response
      const responseText = response.text();
      let responseBody: unknown = responseText;

      if (responseFormat === "json") {
        try {
          responseBody = JSON.parse(responseText);
        } catch {
          await ctx.jobLog("Warning: responseFormat is 'json' but response is not valid JSON, returning as text");
        }
      }

      await ctx.jobLog(`Response: ${response.status} ${response.statusText}`);

      return { status: response.status, body: responseBody };
    },
  };
}
