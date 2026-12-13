/**
 * Whether starting a workflow by hand should ask for a trigger payload.
 *
 * The run actions (workflow list, workflow page, chat card) open the payload
 * dialog first when this says so, and start the run at once otherwise; the
 * other way stays reachable from the run menu, so a wrong guess costs a click.
 *
 * @module
 */
import { getTemplateFields, templateReferences } from "./dagTemplateValidation";
import type { DagWorkflowDefinition } from "./schemas";

/**
 * Whether a path reference reads the trigger (`trigger`, `trigger.payload…`).
 * Any `trigger` reference counts, since `{{trigger}}` or `toJson(trigger)`
 * carry the payload too.
 *
 * @param pathRef - A path reference of a template expression
 * @returns True for references rooted at `trigger`
 */
function readsTrigger(pathRef: string): boolean {
  return pathRef === "trigger" || pathRef.startsWith("trigger.");
}

/**
 * Whether any step template reads the trigger payload. Only templates in the
 * workflow definition are seen: a custom step type whose handler reads the
 * payload in code, or a key computed at run time, is not detected.
 *
 * @param definition - The workflow definition
 * @returns True when a step's template references `trigger`
 */
export function readsTriggerPayload(definition: DagWorkflowDefinition): boolean {
  const slugs = Object.keys(definition.steps);
  for (const step of Object.values(definition.steps)) {
    for (const [, text] of getTemplateFields(step)) {
      for (const ref of templateReferences(text, slugs)) {
        if (ref.pathRefs.some(readsTrigger)) return true;
      }
    }
  }
  return false;
}

/**
 * Whether a manual run should ask for a payload: the trigger declares an
 * `outputSchema` (the author described the input), or a step reads the
 * trigger payload.
 *
 * @param definition - The workflow definition
 * @returns True when the run actions should open the payload dialog
 */
export function asksForRunPayload(definition: DagWorkflowDefinition): boolean {
  return definition.trigger.outputSchema !== undefined || readsTriggerPayload(definition);
}
