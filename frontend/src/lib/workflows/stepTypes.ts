/**
 * Shared utilities for workflow step type labels.
 *
 * Used by both WorkflowStepNode (graph rendering) and WorkflowDetailPage
 * (step type dropdown) to provide consistent labeling. Labels are plain text;
 * icons are rendered separately from the shared icon registry (see
 * `nodeVisuals.ts` / `iconRegistry.ts`).
 */

import { get } from "svelte/store";
import type { SelfReferenceOrder, StepTypeInfo } from "$shared/extensions";
import { extensions } from "../extensions/extensionStore";
import { translateCore as t, translateExtension } from "../i18nCore";
import { extensionTriggerType } from "./triggerTypes";

/**
 * Returns a step type with its label and description translated through the
 * owning extension's catalog (`steps.<type>.label` / `steps.<type>.description`),
 * falling back to the registered English text.
 *
 * @param stepType - The registered step type
 * @returns A copy with the localized label and description
 */
export function localizeStepType<T extends Pick<StepTypeInfo, "type" | "label" | "description" | "extensionName">>(
  stepType: T,
): T {
  const { extensionName, type, description } = stepType;
  return {
    ...stepType,
    label: translateExtension(extensionName, `steps.${type}.label`, stepType.label),
    description:
      description === undefined
        ? undefined
        : translateExtension(extensionName, `steps.${type}.description`, description),
  };
}

/**
 * Looks up a registered custom step type's label from the extension store.
 *
 * @param type - The step type identifier (e.g. "excel")
 * @returns The label, or undefined if not found in any enabled extension
 */
function getCustomStepLabel(type: string): string | undefined {
  const allExtensions = get(extensions);
  for (const ext of allExtensions) {
    if (!ext.enabled || !ext.ui?.stepTypes) continue;
    const match = ext.ui.stepTypes.find((st) => st.type === type);
    if (match) return translateExtension(ext.name, `steps.${type}.label`, match.label);
  }
  return undefined;
}

/**
 * Resolves a custom step type's registered icon id from the extension store.
 *
 * Built-in types (agent, if, case, ...) return undefined because their icons
 * are resolved directly by `visualForStepType` from its built-in map; only
 * custom extension types carry an icon id here.
 *
 * @param type - The step type identifier (e.g. "excel")
 * @returns The icon registry key, or undefined if the type is built-in or has no icon
 */
export function iconIdForType(type: string): string | undefined {
  const allExtensions = get(extensions);
  for (const ext of allExtensions) {
    if (!ext.enabled || !ext.ui?.stepTypes) continue;
    const match = ext.ui.stepTypes.find((st) => st.type === type);
    if (match) return match.icon;
  }
  return undefined;
}

/**
 * Resolves a custom step type's declared palette category from the extension
 * store. This drives the node accent color (control-flow types share the sky
 * "logic" accent with built-in CF nodes; the rest use the amber action accent).
 *
 * Built-in types return undefined because their category comes from the
 * built-in map in `visualForStepType`; only custom extension types carry a
 * category here.
 *
 * @param type - The step type identifier (e.g. "for-each")
 * @returns The category string, or undefined if the type is built-in or declares none
 */
export function categoryForType(type: string): string | undefined {
  const allExtensions = get(extensions);
  for (const ext of allExtensions) {
    if (!ext.enabled || !ext.ui?.stepTypes) continue;
    const match = ext.ui.stepTypes.find((st) => st.type === type);
    if (match) return match.category;
  }
  return undefined;
}

/**
 * Whether a step type may reference its own result (declared by the handler's
 * `selfReference` flag, e.g. `set-variables`). Built-in types never do.
 *
 * @param type - The step type identifier
 * @returns True when the registered step type declares `selfReference`
 */
export function allowsSelfReference(type: string): boolean {
  const allExtensions = get(extensions);
  for (const ext of allExtensions) {
    if (!ext.enabled || !ext.ui?.stepTypes) continue;
    const match = ext.ui.stepTypes.find((st) => st.type === type);
    if (match) return match.selfReference === true;
  }
  return false;
}

/**
 * Returns a plain-text human-readable label for a workflow step type.
 * Handles the built-in agent/control-flow types, triggers, and custom
 * extension types. Icons are rendered separately via the icon registry.
 *
 * @param type - The step type identifier
 * @param triggerType - Optional trigger subtype (webhook, schedule, manual, filewatcher, portal, or an extension type)
 * @returns Plain-text label string (no icon prefix)
 */
export function labelForStepType(type: string, triggerType?: string): string {
  switch (type) {
    case "trigger":
      switch (triggerType) {
        case "webhook":
          return t("stepType.webhookTrigger");
        case "schedule":
          return t("stepType.scheduleTrigger");
        case "manual":
          return t("stepType.manualTrigger");
        case "filewatcher":
          return t("stepType.filewatcherTrigger");
        case "portal":
          return t("stepType.portalTrigger");
        default:
          return (triggerType && extensionTriggerType(triggerType)?.label) || t("stepType.trigger");
      }
    case "agent":
      return t("stepType.agent");
    case "if":
      return t("stepType.if");
    case "case":
      return t("stepType.case");
    case "iterator":
      return t("stepType.iterator");
    case "aggregator":
      return t("stepType.aggregator");
    case "waitFor":
      return t("stepType.waitFor");
    case "humanTask":
      return t("stepType.humanTask");
    case "emit":
      return t("stepType.emit");
    default:
      return getCustomStepLabel(type) ?? `${type.charAt(0).toUpperCase()}${type.slice(1)}`;
  }
}

/**
 * The order in which a self-referencing step type sets its result fields
 * (the handler's `selfReferenceOrder`, e.g. `set-variables` entries).
 *
 * @param type - The step type identifier
 * @returns The declared order, or undefined when the type declares none
 */
export function selfReferenceOrder(type: string): SelfReferenceOrder | undefined {
  for (const ext of get(extensions)) {
    if (!ext.enabled || !ext.ui?.stepTypes) continue;
    const match = ext.ui.stepTypes.find((st) => st.type === type);
    if (match) return match.selfReferenceOrder;
  }
  return undefined;
}
