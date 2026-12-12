import { describe, expect, test } from "bun:test";
import { buildChatSystemPrompt } from "./systemPrompts";

describe("buildChatSystemPrompt", () => {
  test("includes the cards section and allows built-in programs", () => {
    const prompt = buildChatSystemPrompt("<skills/>", "Chat cards: `present <type> <ref>`");
    expect(prompt).toContain("Chat cards: `present <type> <ref>`");
    expect(prompt).toContain("built-in programs (`skill`, `present`)");
  });

  test("leaves the section out when there is none", () => {
    expect(buildChatSystemPrompt("<skills/>")).not.toContain("Chat cards");
  });
});
