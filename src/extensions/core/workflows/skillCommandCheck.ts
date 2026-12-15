/**
 * Skill commands in agent step prompts.
 *
 * Most sandbox commands belong to a skill: `curl` and `web` to `web-fetch`,
 * `workflow` to `workflows`, `convert` to `converter`, and so on. An agent step
 * gets only the commands of the skills it lists in `skills` (plus the core
 * `skill` and `present`). A prompt that tells the agent to run `curl` in a step
 * without `web-fetch` therefore fails at run time, and often quietly: the agent
 * reports that it has no HTTP client and the step still completes.
 *
 * The check is textual, so it only counts a program name where it reads as a
 * command, to keep prose ("convert the totals") from matching:
 * - in inline code or a code block line: `` `curl -s ...` ``
 * - after a shell operator: `| curl`, `&& web fetch`, `$(curl ...)`
 * - at the start of a line, followed by an argument that starts with `-`, a
 *   quote, `/`, `<`, `$` or `http`, or by nothing: `curl -s "https://..."`
 *
 * @module
 */

import type { TemplateWarning } from "./dagTemplateValidation";
import type { DagWorkflowDefinition } from "./schemas";

/** A skill and the commands its scripts register. */
export interface SkillPrograms {
  /** Skill name, as an agent step lists it in `skills`. */
  name: string;
  /** Commands the skill's scripts register in the sandbox. */
  programNames: readonly string[];
}

/**
 * Escapes a string for use inside a regular expression.
 *
 * @param text - Literal text
 * @returns The escaped text
 */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Builds the patterns that find a program name in command position.
 *
 * @param program - The command name
 * @returns Patterns, one per position (see the module docs)
 */
function commandPatterns(program: string): RegExp[] {
  const p = escapeRegExp(program);
  return [
    // Inline code or the start of a fenced line: `curl ...`
    new RegExp(`\`${p}(?=[\\s\`]|$)`),
    // After a shell operator: | curl, && curl, ; curl, $(curl
    new RegExp(`(?:\\||&&|;|\\$\\()[ \\t]*${p}(?=[\\s\`)]|$)`),
    // At a line start, followed by an argument that looks like one, or by nothing.
    new RegExp(`^[ \\t]*(?:\\$[ \\t]+)?${p}(?:[ \\t]+(?:[-"'/<$]|https?:)|[ \\t]*$)`, "m"),
  ];
}

/**
 * Warns about agent steps whose prompt runs a command of a skill the step
 * does not list in `skills`.
 *
 * @param definition - The workflow definition
 * @param skills - The available skills and their commands
 * @returns One warning per step and missing skill, naming the commands found
 */
export function getSkillCommandWarnings(
  definition: DagWorkflowDefinition,
  skills: readonly SkillPrograms[],
): TemplateWarning[] {
  const withPrograms = skills
    .filter((s) => s.programNames.length > 0)
    .map((s) => ({ name: s.name, programs: s.programNames.map((p) => ({ name: p, patterns: commandPatterns(p) })) }));
  const warnings: TemplateWarning[] = [];

  for (const [slug, step] of Object.entries(definition.steps)) {
    if (step.type !== "agent") continue;
    const { prompt, skills: listed } = step as { prompt?: unknown; skills?: unknown };
    if (typeof prompt !== "string") continue;
    const listedSkills = new Set(Array.isArray(listed) ? listed : []);

    for (const skill of withPrograms) {
      if (listedSkills.has(skill.name)) continue;
      const used = skill.programs
        .filter((program) => program.patterns.some((pattern) => pattern.test(prompt)))
        .map((program) => `\`${program.name}\``);
      if (used.length === 0) continue;
      warnings.push({
        stepSlug: slug,
        field: "skills",
        message: `The prompt runs ${used.join(", ")} from skill "${skill.name}", which the step does not list: add "${skill.name}" to its skills, or the command does not exist when the step runs`,
      });
    }
  }
  return warnings;
}
