import { describe, expect, test } from "bun:test";
import { mergeConsumers, parseConsumerList, proposalConfig, proposalConsumers, proposalString } from "./setupCards";

describe("setup card helpers", () => {
  test("parses a typed consumer list", () => {
    expect(parseConsumerList(" workflow:a, ,workflow:b ")).toEqual(["workflow:a", "workflow:b"]);
    expect(parseConsumerList("")).toEqual([]);
  });

  test("adds only the proposed consumers that are not granted yet", () => {
    expect(mergeConsumers(["workflow:a"], ["workflow:a", "workflow:b"])).toEqual(["workflow:a", "workflow:b"]);
    expect(mergeConsumers(["workflow:*"], ["workflow:b"])).toEqual(["workflow:*"]);
  });

  test("reads proposal fields defensively", () => {
    const data = { type: "http", consumers: ["workflow:a", 3], config: { baseUrl: "x" }, description: 5 };
    expect(proposalString(data, "type")).toBe("http");
    expect(proposalString(data, "description")).toBeUndefined();
    expect(proposalConsumers(data)).toEqual(["workflow:a"]);
    expect(proposalConfig(data)).toEqual({ baseUrl: "x" });
    expect(proposalConfig({ config: [1] })).toEqual({});
    expect(proposalConsumers(undefined)).toEqual([]);
  });
});
