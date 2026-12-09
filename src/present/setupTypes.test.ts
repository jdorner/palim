import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ConnectionInfo, ConnectionTypeInfo } from "@shared/connections";
import type { PresentEntry } from "@shared/present";
import type { CommandContext } from "just-bash";
import { buildPresentCommand } from "./command";
import { registerSetupPresentTypes } from "./setupTypes";

const ctx = {} as CommandContext;

const httpType: ConnectionTypeInfo = {
  type: "http",
  label: "HTTP",
  capabilities: ["http"],
  fields: { type: "object", properties: { baseUrl: { type: "string" } } },
  authModes: [
    {
      id: "bearer",
      label: "Bearer",
      fields: { type: "object", properties: { token: { type: "string", sensitive: true } } },
    },
    { id: "none", label: "None" },
  ],
  testable: true,
  extensionName: null,
};

const gitea = {
  name: "gitea",
  type: "http",
  authMode: "bearer",
  consumers: ["workflow:daily"],
  status: "needs_reauth",
} as ConnectionInfo;

let vaultAvailable = true;
let unregister: () => void;
let buffer: PresentEntry[];
let present: ReturnType<typeof buildPresentCommand>;

beforeEach(() => {
  vaultAvailable = true;
  unregister = registerSetupPresentTypes({
    getConnection: (name) => (name === gitea.name ? gitea : null),
    connectionTypes: () => [httpType],
    globalSecrets: () => (vaultAvailable ? [{ key: "GITEA_TOKEN", consumers: ["workflow:*"] }] : undefined),
    hasVariable: (key) => key === "REPORT_TO",
  });
  buffer = [];
  present = buildPresentCommand(buffer);
});

afterEach(() => unregister());

describe("connection card type", () => {
  test("shows an existing connection and notes consumers it lacks", async () => {
    const result = await present(["connection", "gitea", "--data", '{"consumers":["workflow:weekly"]}'], ctx);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(
      "Connection gitea (http, bearer): needs reauth; not yet allowed for workflow:weekly",
    );
    expect(buffer[0]).toMatchObject({ type: "connection", ref: "gitea", data: { consumers: ["workflow:weekly"] } });
  });

  test("accepts a proposal for a new connection", async () => {
    const data = { type: "http", authMode: "bearer", config: { baseUrl: "https://git.example" } };
    const result = await present(["connection", "forgejo", "--data", JSON.stringify(data)], ctx);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Proposed connection forgejo (http)");
  });

  test("refuses a missing connection without a proposal, and bad proposals", async () => {
    const cases: [string[], string][] = [
      [["connection", "forgejo"], "pass --data with at least its type (http)"],
      [["connection", "forgejo", "--data", '{"type":"ftp"}'], 'unknown connection type "ftp"'],
      [["connection", "forgejo", "--data", '{"type":"http","authMode":"oauth"}'], 'unknown sign-in method "oauth"'],
      [["connection", "forgejo", "--data", '{"type":"http","config":{"token":"abc"}}'], "config.token is secret"],
      [["connection", "forgejo", "--data", '{"type":"http","config":{"port":1}}'], "unknown setting config.port"],
      [["connection", "gitea", "--data", '{"type":"mail"}'], "already exists with type http"],
      [["connection", "Gitea"], "invalid connection name"],
      [["connection", "gitea", "--data", '{"consumers":["nope"]}'], 'invalid consumer pattern "nope"'],
    ];
    for (const [args, message] of cases) {
      const result = await present(args, ctx);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(message);
    }
    expect(buffer).toHaveLength(0);
  });
});

describe("secret card type", () => {
  test("says whether the secret is set, never its value", async () => {
    expect((await present(["secret", "GITEA_TOKEN"], ctx)).stdout).toContain("Secret GITEA_TOKEN: set");
    const missing = await present(["secret", "SMTP_PASSWORD", "--data", '{"consumers":["workflow:daily"]}'], ctx);
    expect(missing.stdout).toContain("Secret SMTP_PASSWORD: not set");
    expect(buffer).toHaveLength(2);
  });

  test("has no field for a value", async () => {
    const result = await present(["secret", "SMTP_PASSWORD", "--data", '{"value":"hunter2"}'], ctx);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toContain("hunter2");
    expect(buffer).toHaveLength(0);
  });

  test("refuses bad keys and an unavailable vault", async () => {
    expect((await present(["secret", "smtp"], ctx)).stderr).toContain("invalid secret key");
    vaultAvailable = false;
    expect((await present(["secret", "SMTP_PASSWORD"], ctx)).stderr).toContain("secret vault is not available");
  });
});

describe("variable card type", () => {
  test("says whether the variable is set and accepts a proposed value", async () => {
    expect((await present(["variable", "REPORT_TO"], ctx)).stdout).toContain("Variable REPORT_TO: set");
    const proposed = await present(["variable", "REPORT_CC", "--data", '{"value":"a@example.org"}'], ctx);
    expect(proposed.stdout).toContain("Variable REPORT_CC: not set");
    expect(buffer[1]?.data).toEqual({ value: "a@example.org" });
    expect((await present(["variable", "report"], ctx)).stderr).toContain("invalid variable key");
  });
});
