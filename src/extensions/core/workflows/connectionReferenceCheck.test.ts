import { describe, expect, test } from "bun:test";
import type { ConnectionInfo } from "@shared/connections";
import { Type } from "@sinclair/typebox";
import { connectionField } from "@src/connections/stepField";
import { connectionFieldsOf, findConnectionUsages, getConnectionWarnings } from "./connectionReferenceCheck";
import type { DagWorkflowDefinition } from "./schemas";

const wf = (name: string, steps: Record<string, unknown>) => ({ name, steps }) as unknown as DagWorkflowDefinition;

/** Step schemas: http-request names a connection in `connection`, mail-fetch in `account`. */
const schemas: Record<string, ReturnType<typeof Type.Object>> = {
  "http-request": Type.Object({
    connection: Type.Optional(connectionField({ capabilities: ["http"] })),
    url: Type.String(),
  }),
  "mail-fetch": Type.Object({ account: connectionField({ capabilities: ["imap"] }) }),
  noop: Type.Object({}),
};
const stepSchema = (type: string) => schemas[type];

/**
 * Builds a connection as the service lists it.
 *
 * @param name - Connection name
 * @param overrides - Fields to change
 * @returns The connection
 */
function info(name: string, overrides: Partial<ConnectionInfo> = {}): ConnectionInfo {
  return {
    name,
    type: "http",
    authMode: "bearer",
    config: {},
    secretsSet: ["token"],
    consumers: ["workflow:*"],
    status: "ok",
    lastError: null,
    lastTestedAt: null,
    capabilities: ["http"],
    typeAvailable: true,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe("connectionFieldsOf", () => {
  test("finds the annotated fields with their capabilities", () => {
    expect(connectionFieldsOf(schemas["http-request"])).toEqual([{ field: "connection", capabilities: ["http"] }]);
    expect(connectionFieldsOf(schemas.noop)).toEqual([]);
    expect(connectionFieldsOf(undefined)).toEqual([]);
  });
});

describe("findConnectionUsages", () => {
  test("finds steps whose connection field names the connection", () => {
    const definitions = [
      wf("a", { fetch: { type: "http-request", connection: "github" }, other: { type: "noop" } }),
      wf("b", { fetch: { type: "http-request", connection: "gitlab" } }),
      wf("c", { ask: { type: "agent", prompt: "use github" }, x: { type: "http-request", connection: "github" } }),
    ];
    expect(findConnectionUsages(definitions, "github")).toEqual([
      { workflow: "a", step: "fetch" },
      { workflow: "c", step: "x" },
    ]);
    expect(findConnectionUsages(definitions, "none")).toEqual([]);
  });

  test("with the step schemas, finds any annotated field and ignores unannotated ones", () => {
    const definitions = [
      wf("a", { mail: { type: "mail-fetch", account: "inbox" } }),
      wf("b", { other: { type: "noop", connection: "inbox" } }),
    ];
    expect(findConnectionUsages(definitions, "inbox", stepSchema)).toEqual([{ workflow: "a", step: "mail" }]);
  });
});

describe("getConnectionWarnings", () => {
  const connections: Record<string, ConnectionInfo> = {
    github: info("github"),
    private: info("private", { consumers: ["workflow:other"] }),
    mail: info("mail", { type: "imap", capabilities: ["imap"] }),
    orphan: info("orphan", { type: "gone", capabilities: [], typeAvailable: false }),
  };
  const warningsFor = (steps: Record<string, unknown>) =>
    getConnectionWarnings(wf("report", steps), stepSchema, (name) => connections[name] ?? null);

  test("accepts a fitting connection that allows the workflow", () => {
    expect(warningsFor({ fetch: { type: "http-request", connection: "github", url: "/" } })).toEqual([]);
  });

  test("warns about a connection that does not exist", () => {
    expect(warningsFor({ fetch: { type: "http-request", connection: "nope", url: "/" } })).toEqual([
      {
        stepSlug: "fetch",
        field: "connection",
        message: 'Connection "nope" does not exist (set it up on the Connections page)',
      },
    ]);
  });

  test("warns about a missing capability, an unavailable type, and a workflow that is not a consumer", () => {
    const messages = warningsFor({
      a: { type: "http-request", connection: "mail", url: "/" },
      b: { type: "http-request", connection: "orphan", url: "/" },
      c: { type: "http-request", connection: "private", url: "/" },
    }).map((w) => `${w.stepSlug}: ${w.message}`);
    expect(messages).toEqual([
      'a: Connection "mail" (type imap) cannot be used here: it lacks http',
      'b: Connection "orphan" has type "gone", which is not available (extension disabled)',
      'c: Connection "private" does not allow this workflow: add "workflow:report" to its consumers on the Connections page',
    ]);
  });

  test("only the consumer warning offers to allow the workflow", () => {
    const warnings = warningsFor({
      a: { type: "http-request", connection: "mail", url: "/" },
      c: { type: "http-request", connection: "private", url: "/" },
    });
    expect(warnings.map((w) => w.allowConsumer)).toEqual([
      undefined,
      { connection: "private", consumer: "workflow:report" },
    ]);
  });

  test("leaves steps without a connection, templates, and unknown step types alone", () => {
    expect(
      warningsFor({
        a: { type: "http-request", url: "/" },
        b: { type: "http-request", connection: "{{trigger.payload.c}}", url: "/" },
        c: { type: "unknown-type", connection: "nope" },
      }),
    ).toEqual([]);
  });
});
