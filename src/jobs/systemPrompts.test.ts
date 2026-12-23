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

  test("says the agent runs in Palim and names the workflow skills", () => {
    const prompt = buildChatSystemPrompt("<skills/>");
    expect(prompt).toContain("assistant of Palim");
    expect(prompt).toContain("`workflow-design`");
  });

  test("explains the portal and tasks only when they are on", () => {
    expect(buildChatSystemPrompt("<skills/>")).not.toContain("portal");
    const prompt = buildChatSystemPrompt("<skills/>", "", { portal: true });
    expect(prompt).toContain("`portal` trigger");
    expect(prompt).toContain("`humanTask` step");
  });
});
