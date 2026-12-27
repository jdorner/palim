import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { convertToLlm, renderCardNotes, uiNoteMessage } from "./notes";
import { registerPresentType } from "./registry";

const user = (content: AgentMessage["content"]) => ({ role: "user", content, timestamp: 1 }) as AgentMessage;
const note = (content: string) => ({ role: "uiNote", content, timestamp: 1 }) as AgentMessage;
const assistant = { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 1 } as AgentMessage;

describe("renderCardNotes", () => {
  let unregister: () => void;
  beforeAll(() => {
    unregister = registerPresentType("notes-render-test", {
      description: "test",
      refHint: "<name>",
      summarize: (ref) => ref,
      notes: { run: "The user ran {ref}; {ref} is running." },
    });
  });
  afterAll(() => unregister());

  test("fills every {ref} and keeps the order", () => {
    expect(
      renderCardNotes([
        { type: "notes-render-test", ref: "a", action: "run" },
        { type: "notes-render-test", ref: "b", action: "run" },
      ]),
    ).toEqual(["The user ran a; a is running.", "The user ran b; b is running."]);
  });

  test("drops notes without a template, inherited keys included", () => {
    expect(
      renderCardNotes([
        { type: "notes-render-test", ref: "a", action: "toString" },
        { type: "notes-render-test", ref: "a", action: "stop" },
        { type: "missing", ref: "a", action: "run" },
      ]),
    ).toEqual([]);
  });

  test("puts the ref on one line and drops a ref that is only control characters", () => {
    expect(
      renderCardNotes([
        { type: "notes-render-test", ref: "a\r\nb", action: "run" },
        { type: "notes-render-test", ref: "\n", action: "run" },
      ]),
    ).toEqual(["The user ran a b; a b is running."]);
  });

  test("uiNoteMessage joins the lines and is undefined without any", () => {
    expect(uiNoteMessage([])).toBeUndefined();
    expect(uiNoteMessage(["one", "two"])?.content).toBe("one\ntwo");
  });
});

describe("convertToLlm", () => {
  test("folds notes into the next user message", () => {
    const out = convertToLlm([user("hi"), assistant, note("The user ran a."), user("go on")]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const text = out[2]!.content as string;
    expect(text).toContain("- The user ran a.");
    expect(text.endsWith("\n\ngo on")).toBe(true);
  });

  test("puts notes first in a user message with content blocks", () => {
    const out = convertToLlm([note("The user ran a."), user([{ type: "text", text: "go on" }])]);
    const content = out[0]!.content as { type: string; text: string }[];
    expect(content).toHaveLength(2);
    expect(content[0]!.text).toContain("- The user ran a.");
    expect(content[1]!.text).toBe("go on");
  });

  test("notes after the last user message (a rerun) go into it", () => {
    const out = convertToLlm([user("first"), note("one"), note("two\nthree")]);
    expect(out).toHaveLength(1);
    const text = out[0]!.content as string;
    expect(text).toContain("- one\n- two\n- three");
    expect(text.endsWith("first")).toBe(true);
  });

  test("notes with no user message to join become one of their own", () => {
    const out = convertToLlm([user("hi"), assistant, note("one")]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(out[2]!.content as string).toContain("- one");
  });

  test("sends the text of a cancelled answer as an ordinary answer", () => {
    const cancelled = {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "hm" },
        { type: "text", text: "Apples are" },
      ],
      stopReason: "aborted",
      timestamp: 1,
    } as unknown as AgentMessage;
    const out = convertToLlm([user("hi"), cancelled, user("go on")]);
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(out[1]).toMatchObject({ content: [{ type: "text", text: "Apples are" }], stopReason: "stop" });
  });

  test("leaves out a cancelled answer without text", () => {
    const cancelled = {
      role: "assistant",
      content: [{ type: "thinking", thinking: "hm" }],
      stopReason: "aborted",
      timestamp: 1,
    } as unknown as AgentMessage;
    expect(convertToLlm([user("hi"), cancelled]).map((m) => m.role)).toEqual(["user"]);
  });

  test("drops other roles, as the default does", () => {
    const push = { role: "push", content: "x", timestamp: 1 } as unknown as AgentMessage;
    expect(convertToLlm([push, user("hi")]).map((m) => m.role)).toEqual(["user"]);
  });
});
