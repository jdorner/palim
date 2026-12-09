import { describe, expect, test } from "bun:test";
import { formatSetupCards, setupCardCommand, setupCardFor } from "./setupCards";

describe("setupCardFor", () => {
  test("maps the warnings a setup card resolves to that card", () => {
    expect(setupCardFor('Connection "gmail" does not exist (set it up on the Connections page)')).toEqual({
      type: "connection",
      ref: "gmail",
      accessOnly: false,
    });
    expect(setupCardFor('Connection "crm" does not allow this workflow: add "workflow:x" to its consumers')).toEqual({
      type: "connection",
      ref: "crm",
      accessOnly: true,
    });
    expect(setupCardFor('Secret "API_KEY" not found in vault')).toEqual({
      type: "secret",
      ref: "API_KEY",
      accessOnly: false,
    });
    expect(setupCardFor('Secret "API_KEY" access denied for workflow "x": no consumer')).toMatchObject({
      type: "secret",
      accessOnly: true,
    });
    expect(setupCardFor('Variable "REGION" not found')).toMatchObject({ type: "variable", ref: "REGION" });
    expect(setupCardFor('Schedule "mornings" does not exist')).toMatchObject({ type: "schedule", ref: "mornings" });
    expect(setupCardFor('Webhook "orders" does not exist')).toMatchObject({ type: "webhook", ref: "orders" });
    expect(setupCardFor('File watcher "inbox" does not exist')).toBeNull();
    expect(setupCardFor("Step reads a field of free text")).toBeNull();
  });
});

describe("setupCardCommand", () => {
  test("proposes the workflow as consumer and leaves the rest to the agent", () => {
    expect(setupCardCommand({ type: "connection", ref: "gmail", accessOnly: false }, "mail")).toBe(
      `present connection 'gmail' --data '{"type":"<type>","consumers":["workflow:mail"]}'`,
    );
    expect(setupCardCommand({ type: "connection", ref: "gmail", accessOnly: true }, "mail")).toBe(
      `present connection 'gmail' --data '{"consumers":["workflow:mail"]}'`,
    );
    expect(setupCardCommand({ type: "variable", ref: "REGION", accessOnly: false }, "mail")).toBe(
      "present variable 'REGION'",
    );
  });
});

describe("formatSetupCards", () => {
  test("lists one card per missing object, and nothing without one", () => {
    const block = formatSetupCards(
      ['Secret "KEY" not found in vault', 'Secret "KEY" not found in vault', "Other warning"],
      "mail",
    );
    expect(block.match(/present secret/g)).toHaveLength(1);
    expect(block).toContain("Missing prerequisites");
    expect(formatSetupCards(["Other warning"], "mail")).toBe("");
  });
});
