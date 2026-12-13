import { describe, expect, test } from "bun:test";
import { allowConnectionConsumers } from "./connectionAccess";

describe("allowConnectionConsumers", () => {
  test("posts the patterns to the connection and returns it", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const result = await allowConnectionConsumers(
      async (url, init) => {
        calls.push({ url, init });
        return Response.json({ name: "my api", consumers: ["workflow:daily"] });
      },
      "my api",
      ["workflow:daily"],
    );
    expect(calls[0].url).toBe("/api/connections/my%20api/consumers");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ patterns: ["workflow:daily"] });
    expect(result.consumers).toEqual(["workflow:daily"]);
  });

  test("throws the server's message", async () => {
    const failing = async () => Response.json({ error: "Connection not found: x" }, { status: 404 });
    await expect(allowConnectionConsumers(failing, "x", ["agent"])).rejects.toThrow("Connection not found: x");
  });
});
