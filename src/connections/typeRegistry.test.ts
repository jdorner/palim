/**
 * Tests for the connection type lookup, definition checks, and serialization.
 */

import { describe, expect, test } from "bun:test";
import { Type } from "@sinclair/typebox";
import { ConnectionTypeRegistry, connectionTypeProblem, serializeConnectionType } from "./typeRegistry";
import type { ConnectionTypeDefinition } from "./types";

const definition: ConnectionTypeDefinition = {
  label: "Bot",
  capabilities: ["chat"],
  fields: Type.Object({ host: Type.String() }),
  authModes: { token: { label: "Token", fields: Type.Object({ token: Type.String({ sensitive: true }) }) } },
};

describe("connectionTypeProblem", () => {
  test("accepts a valid definition", () => {
    expect(connectionTypeProblem("bot", definition)).toBeNull();
  });

  test("names what is wrong", () => {
    expect(connectionTypeProblem("Bad", definition)).toContain("not a valid name");
    expect(connectionTypeProblem("http", definition)).toContain("core type");
    expect(connectionTypeProblem("bot", { ...definition, label: "" })).toContain("label");
    expect(connectionTypeProblem("bot", { ...definition, capabilities: undefined as never })).toContain("capabilities");
    expect(connectionTypeProblem("bot", { ...definition, authModes: {} })).toContain("sign-in method");
    expect(
      connectionTypeProblem("bot", {
        ...definition,
        authModes: { token: { label: "T", fields: Type.Object({ host: Type.String() }) } },
      }),
    ).toContain('repeats the field "host"');
    expect(connectionTypeProblem("bot", { ...definition, capabilities: ["http"] })).toContain("no httpAccess()");
    expect(
      connectionTypeProblem("bot", {
        ...definition,
        capabilities: ["http"],
        httpAccess: () => ({ baseUrl: "https://x.example", headers: {}, query: {} }),
      }),
    ).toBeNull();
  });
});

describe("connectionTypeProblem (OAuth2)", () => {
  test("refuses field names in the reserved oauth. namespace", () => {
    expect(
      connectionTypeProblem("bot", {
        ...definition,
        fields: Type.Object({ "oauth.refreshToken": Type.String() }),
      }),
    ).toContain("reserved");
  });

  test("refuses an OAuth2 sign-in method with an unknown grant", () => {
    expect(
      connectionTypeProblem("bot", {
        ...definition,
        authModes: { odd: { label: "Odd", oauth: { grant: "implicit" as never, settings: () => ({}) as never } } },
      }),
    ).toContain("OAuth2");
  });
});

describe("ConnectionTypeRegistry", () => {
  test("lists core types first, then extension types, and finds both", () => {
    const registry = new ConnectionTypeRegistry(() => [{ type: "bot", definition, extensionName: "bot-ext" }]);
    expect(registry.list().map((t) => t.type)).toEqual([
      "http",
      "mail",
      "google",
      "microsoft",
      "github",
      "oauth2",
      "bot",
    ]);
    expect(registry.get("http")?.extensionName).toBeNull();
    expect(registry.get("bot")?.extensionName).toBe("bot-ext");
    expect(registry.get("nope")).toBeUndefined();
    expect(registry.get("toString")).toBeUndefined();
  });
});

describe("serializeConnectionType", () => {
  test("turns schemas into plain JSON Schema and the test into a flag", () => {
    const info = serializeConnectionType({ type: "bot", definition, extensionName: "bot-ext" });
    expect(info).toMatchObject({
      type: "bot",
      label: "Bot",
      capabilities: ["chat"],
      testable: false,
      extensionName: "bot-ext",
      authModes: [{ id: "token", label: "Token" }],
    });
    expect(info.authModes[0]?.fields).toMatchObject({ properties: { token: { sensitive: true, type: "string" } } });
    const http = serializeConnectionType(new ConnectionTypeRegistry().get("http")!);
    expect(http.testable).toBe(true);
    expect(http.authModes.map((m) => m.id)).toEqual(["none", "bearer", "basic", "apiKey"]);
  });
});
