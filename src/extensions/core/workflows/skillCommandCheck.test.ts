import { describe, expect, test } from "bun:test";
import type { DagWorkflowDefinition } from "./schemas";
import { getSkillCommandWarnings, type SkillPrograms } from "./skillCommandCheck";

const SKILLS: SkillPrograms[] = [
  { name: "web-fetch", programNames: ["web", "curl"] },
  { name: "converter", programNames: ["convert"] },
  { name: "memory", programNames: [] },
];

const wf = (steps: Record<string, unknown>) => ({ name: "wf", steps }) as unknown as DagWorkflowDefinition;
const agent = (prompt: string, extra: Record<string, unknown> = {}) => ({ type: "agent", prompt, ...extra });

describe("getSkillCommandWarnings", () => {
  test("warns when a prompt runs curl without the web-fetch skill", () => {
    const warnings = getSkillCommandWarnings(
      wf({ fetch: agent('Fetch each story with:\ncurl -s "https://example.com/item/<id>.json"', { tools: ["exec"] }) }),
      SKILLS,
    );
    expect(warnings).toEqual([
      {
        stepSlug: "fetch",
        field: "skills",
        message:
          'The prompt runs `curl` from skill "web-fetch", which the step does not list: add "web-fetch" to its skills, or the command does not exist when the step runs',
      },
    ]);
  });

  test("is quiet when the step lists the skill", () => {
    const def = wf({ fetch: agent("Run `curl -s https://example.com`", { skills: ["web-fetch"] }) });
    expect(getSkillCommandWarnings(def, SKILLS)).toEqual([]);
  });

  test("finds commands in inline code and after shell operators, and names each once", () => {
    const def = wf({
      a: agent("Use `web fetch https://example.com` and then `curl` the API."),
      b: agent("Count them: cat ids.txt | curl -s -d @- https://example.com && convert out.pdf"),
    });
    expect(getSkillCommandWarnings(def, SKILLS).map((w) => [w.stepSlug, w.message.split(" from ")[0]])).toEqual([
      ["a", "The prompt runs `web`, `curl`"],
      ["b", "The prompt runs `curl`"],
      ["b", "The prompt runs `convert`"],
    ]);
  });

  test("ignores program names in prose", () => {
    const def = wf({
      a: agent("Summarize the web page and convert the totals to euros.\nconvert the result into a table"),
      b: agent("Curl up with a good book.\nweb pages are listed below"),
    });
    expect(getSkillCommandWarnings(def, SKILLS)).toEqual([]);
  });

  test("ignores non-agent steps and prompts that are not strings", () => {
    const def = wf({
      http: { type: "http-request", url: "https://example.com", prompt: "curl -s https://example.com" },
      odd: { type: "agent", prompt: ["curl -s https://example.com"] },
    });
    expect(getSkillCommandWarnings(def, SKILLS)).toEqual([]);
  });
});
